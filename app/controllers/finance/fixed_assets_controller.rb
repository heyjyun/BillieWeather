module Finance
  # Fixed Assets (docs/architecture/fixed-assets.md): the overview and list of the person's physical assets,
  # one asset's page, creating (by hand, from a sentence or from a document, always confirmed by the person),
  # editing, archiving, disposing, deleting, and the asset's documents. Every query is scoped to
  # current_user; another person's asset is a 404. Valuations, loans, income and costs, transaction links
  # and custom categories are in FixedAssetRecordsController.
  class FixedAssetsController < BaseController
    include PrivateFileDelivery

    FIELDS = %w[name category custom_category_id usage currency ownership_percent location acquired_on purchase_price acquisition_costs
      depreciation_method useful_life_months residual_value include_in_net_worth note archived_at disposed_on disposal_price disposal_costs
      asset_type asset_use financing_status details accounting valuation_refresh valuation_auto_apply disposal_method].freeze
    MONEY_FIELDS = %w[purchase_price acquisition_costs residual_value].freeze
    STATUSES = %w[active archived disposed all].freeze
    SORTS = %w[manual name value gain acquired].freeze
    VIEWS = %w[portfolio accounting].freeze

    before_action :load_asset, only: [:show, :edit, :update, :destroy, :archive, :unarchive, :dispose, :reinstate, :insight, :attach, :document, :detach,
      :financing, :display, :estimate_asset]

    # Feature Entitlements (FixedAssets::Entitlements): every capability is granted to every authorized account
    # today; the checks exist so a future edition can narrow access without touching the data.
    ENTITLED = {"register" => "fixed_assets.register_export", "estimate_asset" => "fixed_assets.valuation_engine", "estimate" => "fixed_assets.valuation_engine",
                "execute" => "fixed_assets.billie_actions", "undo_billie" => "fixed_assets.billie_actions", "display_options" => "fixed_assets.display_options", "display" => "fixed_assets.display_options"}.freeze
    before_action { (capability = ENTITLED[action_name]) && !FixedAssets::Entitlements.granted?(current_user, capability) && head(:forbidden) }

    def index
      @portfolio = FixedAssets::Portfolio.for(current_user)
      @filters = {q: params[:q].to_s.squish.first(100), category: params[:category].presence_in(FixedAsset::CATEGORIES),
                  usage: params[:usage].presence_in(FixedAsset::USAGES), use: params[:use].presence_in(FixedAsset::ASSET_USES),
                  status: params[:status].presence_in(STATUSES) || "active", sort: params[:sort].presence_in(SORTS) || "manual"}
      @view = params[:view].presence_in(VIEWS) || "portfolio"
      @assets = filtered(@portfolio.assets)
      @insights = FixedAssets::Insights.new(portfolio: @portfolio).observations
      @categories = current_user_categories
      @display = FixedAssets::DisplayOptions.global(current_user)
      @summary = @portfolio.summary
      @loan_terms = LoanTerms.where(user_id: current_user.id).index_by(&:bank_account_id)
      prepare_quick_add
    end

    # Billie on Fixed Assets: knowledge, action or answer-to-action (FixedAssets::Assistant). Never saves:
    # an action is shown as an editable preview that the person confirms (execute, or the Quick Add form).
    def billie
      index
      @billie_text = params[:message].to_s.first(FixedAssets::Drafting::MAX_TEXT)
      @billie_reply = FixedAssets::Assistant.new(user: current_user, portfolio: @portfolio, consent: params[:consent].to_s == "1").respond(@billie_text)
      if (action = @billie_reply.action) && action.type == "fixed_asset.create"
        apply_draft_params(action.params)
      end
      respond_to do |format|
        format.html { render :index }
        format.json { render json: {reply: @billie_reply.to_h} }
      end
    end

    # Executes a Billie action the person confirmed in the page's editable preview, through the shared Billie Command
    # pipeline (BillieCommand::Gateway#propose + #confirm): the same allowlisted commands, validation, record-version
    # binding, single transaction, audit and one-shot undo as the command bar and Ask Billie. The idempotency key is the
    # command request id, so a repeated submission replays the stored result instead of running again.
    COMMAND_FOR = {"fixed_asset.valuation.create" => "fixed_asset.valuation.record", "fixed_asset.loan.link" => "fixed_asset.loan.link"}.freeze

    def execute
      type = params[:action_type].to_s
      asset = current_user_assets.find(params[:asset_id])
      intent = COMMAND_FOR[type]
      return head(:unprocessable_entity) unless intent
      parameters = {"asset" => asset.id.to_s}
      if intent == "fixed_asset.valuation.record"
        parameters.merge!("amount" => params[:amount].to_s.strip, "date" => params[:valued_on].to_s.strip.presence).compact!
      else
        parameters["account"] = params[:loan_account_id].to_s
        parameters["allocation_percent"] = params[:allocation_percent].to_s.strip.presence
        parameters.compact!
      end
      key = params[:idempotency_key].to_s.downcase
      request_id = key.match?(BillieCommand::Protocol::UUID) ? key : SecureRandom.uuid
      outcome = run_command(intent, parameters, request_id)
      if outcome[:status] == :completed
        flash[:billie_undo] = outcome[:undo_token] if outcome[:undo_token]
        redirect_to finance_fixed_asset_path(asset), status: :see_other, notice: t("billie.fixed_assets.billie.done")
      else
        redirect_to finance_fixed_assets_path, status: :see_other, alert: t("billie.fixed_assets.billie.not_done", default: t("billie.fixed_assets.errors.value_invalid"))
      end
    end

    # One-shot undo of the last Billie change (token from the shared pipeline; refused when the records changed since).
    def undo_billie
      gateway = BillieCommand::Gateway.new(user: current_user, urls: Ai::CommandTools.default_urls)
      gateway.undo(params[:token].to_s)
      undone = gateway.events.log.last&.dig(:event) == "command.undone"
      redirect_to finance_fixed_assets_path, status: :see_other,
        **(undone ? {notice: t("billie.fixed_assets.billie.undone")} : {alert: t("billie.fixed_assets.billie.undo_refused")})
    end

    # Estimate market value without saving anything (Quick Add): JSON for the "Estimate market value" link.
    def estimate
      attrs = params.fetch(:fixed_asset, {}).permit(:category, :currency, :purchase_price, :acquisition_costs, :acquired_on, details: {})
      asset = current_user_assets.new(name: "estimate", category: attrs[:category].presence_in(FixedAsset::CATEGORIES) || "other",
        currency: attrs[:currency].presence_in(Fx::Registry::SELECTABLE) || @profile.currency, details: attrs[:details] || {})
      %i[purchase_price acquisition_costs].each { |f| (v = FixedAssets::Input.money(attrs[f])).is_a?(BigDecimal) && asset[f] = v }
      result = FixedAssets::ValuationEngine.new(asset: asset, today: finance_today, comparables: comparables_param).estimate
      render json: {result: result.to_h, providers: FixedAssets::ValuationEngine.providers_for(asset.category)}
    end

    # Estimate for a saved asset: stores the result as a suggestion (never the value until Use).
    def estimate_asset
      result = FixedAssets::ValuationEngine.new(asset: @asset, today: finance_today, comparables: comparables_param, condition: params[:condition]).estimate
      if result.estimated?
        valuation = FixedAssets::ValuationReview.suggest!(asset: @asset, user: current_user, result: result)
        audit!("create", valuation, {}, {"status" => "suggested", "method" => result.method, "amount" => result.amount.to_s("F")})
        redirect_to finance_fixed_asset_path(@asset, anchor: "asset-valuation"), status: :see_other, notice: t("billie.fixed_assets.valuation_engine.suggested")
      else
        redirect_to finance_fixed_asset_path(@asset, anchor: "asset-valuation", estimate: "insufficient"), status: :see_other, alert: t("billie.fixed_assets.valuation_engine.insufficient")
      end
    end

    # The one-row Financing selector on the asset page.
    def financing
      FixedAsset.transaction do
        before = audit_values(@asset, FIELDS)
        FixedAssets::FinancingChoice.new(user: current_user, asset: @asset, today: finance_today).apply!(financing_params)
        audit!("update", @asset, before, audit_values(@asset.reload, FIELDS))
      end
      redirect_to finance_fixed_asset_path(@asset, anchor: "asset-financing"), status: :see_other, notice: t("billie.fixed_assets.financing.saved")
    rescue FixedAssets::FinancingChoice::Invalid, ActiveRecord::RecordInvalid => error
      redirect_to finance_fixed_asset_path(@asset, anchor: "asset-financing"), status: :see_other, alert: financing_error(error)
    end

    # Display Options. Global (PATCH /display) or one asset's overrides (PATCH /:id/display). Presentation only.
    def display_options
      if params[:reset].present?
        FixedAssets::DisplayOptions.reset_global!(current_user)
      else
        FixedAssets::DisplayOptions.save_global!(current_user, columns: Array(params[:columns]), strong_loss_color: params[:strong_loss_color])
      end
      respond_to do |format|
        format.html { redirect_to finance_fixed_assets_path, status: :see_other, notice: t("billie.fixed_assets.display.saved") }
        format.json { render json: FixedAssets::DisplayOptions.global(current_user) }
      end
    end

    def display
      global = FixedAssets::DisplayOptions.global(current_user)[:columns]
      visible = Array(params[:visible]).map(&:to_s) & FixedAssets::DisplayOptions::METRICS
      overrides = params[:reset].present? ? {} : {"show" => visible - global, "hide" => global - visible}
      @asset.update!(display_overrides: overrides)
      redirect_back_or_to finance_fixed_asset_path(@asset), status: :see_other, notice: t("billie.fixed_assets.display.saved")
    end

    # Fixed Asset Register export (Accounting view), CSV with formula cells neutralised.
    def register
      portfolio = FixedAssets::Portfolio.for(current_user)
      rows = FixedAssets::Accounting::Register.rows(portfolio.assets.reject(&:archived?), on: finance_today)
      headers = FixedAssets::Accounting::Register::COLUMNS.index_with { |key| t("billie.fixed_assets.register.columns.#{key}") }
      send_data FixedAssets::Accounting::Register.to_csv(rows, headers: headers), type: "text/csv; charset=utf-8", filename: "fixed-asset-register-#{finance_today.iso8601}.csv"
    end

    def show
      @portfolio = FixedAssets::Portfolio.for(current_user)
      @asset = @portfolio.assets.find { |asset| asset.id == @asset.id }
      @metrics = @portfolio.metrics_for(@asset)
      @observations = FixedAssets::Insights.new(portfolio: @portfolio).for_asset(@asset)
      @display = FixedAssets::DisplayOptions.global(current_user)
      @loan_terms = LoanTerms.where(user_id: current_user.id).index_by(&:bank_account_id)
      @history = AuditEvent.where(user_id: current_user.id).where("(subject_type = 'FixedAsset' AND subject_id = :id) OR (subject_type = 'FixedAssetValuation' AND subject_id IN (:valuations))",
        id: @asset.id.to_s, valuations: @asset.valuations.map { |v| v.id.to_s }.presence || [""]).newest_first.limit(30).to_a
      prepare_quick_add
      load_record_choices
    end

    def new
      @asset = current_user_assets.new(currency: @profile.currency, category: params[:category].presence_in(FixedAsset::CATEGORIES) || "other", usage: "personal")
      @initial = {valued_on: finance_today}
      @categories = current_user_categories
      prepare_quick_add
    end

    # The sentence or document → a draft that fills the form. Nothing is saved here.
    def draft
      drafting = FixedAssets::Drafting.new(user: current_user, consent: params[:consent].to_s == "1")
      result = if params[:document].respond_to?(:read)
        drafting.from_document(params[:document]).first
      else
        drafting.from_text(params[:description])
      end
      if result.empty?
        redirect_to new_finance_fixed_asset_path, alert: t("billie.fixed_assets.draft.nothing_found")
        return
      end
      @draft = result
      @asset = current_user_assets.new({currency: @profile.currency, usage: "personal", category: "other"}.merge(result.attributes.compact))
      @initial = {current_value: result.valuation&.dig(:amount), valued_on: result.valuation&.dig(:valued_on) || finance_today, source: result.valuation&.dig(:source)}
      @initial_flows = result.cash_flows
      @categories = current_user_categories
      if (type = FixedAssets::Taxonomy.guess_type([result.attributes[:name], params[:description]].compact.join(" ")))
        @asset.asset_type = type
        @asset.category = FixedAssets::Taxonomy.category_for(type)
      end
      prepare_quick_add
      flash.now[:notice] = t("billie.fixed_assets.draft.review")
      render :new
    rescue FixedAssets::Drafting::DocumentError => error
      redirect_to new_finance_fixed_asset_path, alert: t("billie.fixed_assets.draft.errors.#{error.code}")
    end

    def create
      @asset = current_user_assets.new(sort_order: (current_user_assets.maximum(:sort_order) || 0) + 1)
      @initial = initial_params
      @initial_flows = initial_flow_params
      @categories = current_user_categories
      @financing = financing_params
      saved = FixedAsset.transaction do
        problems = assign(@asset)
        @asset.valid?
        problems.each { |field| @asset.errors.add(field, :not_a_number) }
        initial_valid?
        raise ActiveRecord::Rollback unless @asset.errors.empty?
        @asset.save!
        if @initial[:current_value]
          @asset.valuations.create!(user: current_user, amount: @initial[:current_value], valued_on: @initial[:valued_on] || finance_today,
            source: @initial[:source].presence_in(FixedAssetValuation::SOURCES) || "manual", method: @initial[:method].presence_in(FixedAssetValuation::METHODS),
            range_low: @initial[:range_low], range_high: @initial[:range_high], confidence: @initial[:confidence].presence_in(FixedAssetValuation::CONFIDENCES),
            comparable_count: @initial[:comparable_count], evidence: @initial[:evidence] || [])
        end
        @initial_flows.each { |flow| @asset.cash_flows.create!(flow.merge(user: current_user)) }
        begin
          FixedAssets::FinancingChoice.new(user: current_user, asset: @asset, today: finance_today).apply!(@financing)
        rescue FixedAssets::FinancingChoice::Invalid, ActiveRecord::RecordInvalid => error
          @asset.errors.add(:base, financing_error(error))
          raise ActiveRecord::Rollback
        end
        audit!("create", @asset, {}, audit_values(@asset, FIELDS))
        true
      end
      if saved
        redirect_to finance_fixed_asset_path(@asset), notice: t("billie.fixed_assets.notices.created", name: @asset.name)
      else
        prepare_quick_add
        render :new, status: :unprocessable_entity
      end
    end

    def edit
      @categories = current_user_categories
      prepare_quick_add
    end

    def update
      before = audit_values(@asset, FIELDS)
      problems = assign(@asset)
      @asset.valid?
      problems.each { |field| @asset.errors.add(field, :not_a_number) }
      if @asset.errors.empty? && @asset.save
        audit!("update", @asset, before, audit_values(@asset, FIELDS))
        redirect_to finance_fixed_asset_path(@asset), notice: t("billie.fixed_assets.notices.updated", name: @asset.name)
      else
        @categories = current_user_categories
        prepare_quick_add
        render :edit, status: :unprocessable_entity
      end
    end

    # Deletes the asset and its own records (valuations, links, estimates, documents). Linked loan accounts,
    # transactions and Recurring & Bills rules are kept: they belong to Accounts and Transactions.
    def destroy
      before = audit_values(@asset, FIELDS)
      FixedAsset.transaction do
        @asset.documents.each(&:purge)
        @asset.destroy!
        audit!("delete", @asset, before, {}, summary: @asset.name)
      end
      redirect_to finance_fixed_assets_path, status: :see_other, notice: t("billie.fixed_assets.notices.deleted", name: @asset.name)
    end

    def archive = lifecycle!("archive", archived_at: Time.current)

    def unarchive = lifecycle!("unarchive", archived_at: nil)

    def dispose
      day = FixedAssets::Input.date(params[:disposed_on])
      price = FixedAssets::Input.money(params[:disposal_price])
      costs = FixedAssets::Input.money(params[:disposal_costs])
      if day.nil? || [day, price, costs].include?(:invalid) || day > finance_today
        redirect_to finance_fixed_asset_path(@asset, anchor: "asset-dispose"), alert: t("billie.fixed_assets.errors.disposal_invalid")
        return
      end
      lifecycle!("dispose", disposed_on: day, disposal_price: price, disposal_costs: costs, disposal_method: params[:disposal_method].presence_in(FixedAsset::DISPOSAL_METHODS) || "sale")
    end

    # Linked loans are not settled by a disposal: they stay loan accounts until the person records the payoff.
    def reinstate = lifecycle!("reinstate", disposed_on: nil, disposal_price: nil, disposal_costs: nil, disposal_method: nil)

    # AI analysis of one asset (or, from the overview, of all of them). Only with consent for this request.
    # The answer is rendered into the page, never stored (and never put in the cookie session).
    def insight
      show
      @ai_result = FixedAssets::Insights.new(portfolio: @portfolio).explain(user: current_user, consent: params[:consent].to_s == "1", asset: @asset)
      flash.now[@ai_result.text ? :notice : :alert] = t(@ai_result.text ? "billie.fixed_assets.ai.ready" : "billie.fixed_assets.ai.unavailable")
      render :show
    end

    def portfolio_insight
      index
      @ai_result = FixedAssets::Insights.new(portfolio: @portfolio).explain(user: current_user, consent: params[:consent].to_s == "1")
      flash.now[@ai_result.text ? :notice : :alert] = t(@ai_result.text ? "billie.fixed_assets.ai.ready" : "billie.fixed_assets.ai.unavailable")
      render :index
    end

    # Files are checked before anything is stored: type (by content, not by name), size and count.
    def attach
      files = Array(params[:documents]).select { |file| file.respond_to?(:read) }.first(FixedAsset::MAX_DOCUMENTS)
      if files.empty?
        redirect_to finance_fixed_asset_path(@asset, anchor: "asset-documents"), alert: t("billie.fixed_assets.documents.choose")
        return
      end
      problem = if @asset.documents.count + files.length > FixedAsset::MAX_DOCUMENTS then :too_many
      elsif files.any? { |file| file.size > FixedAsset::MAX_DOCUMENT_BYTES } then :too_large
      elsif files.any? { |file| !FixedAsset::DOCUMENT_TYPES.include?(Marcel::MimeType.for(file.tempfile || file, name: file.original_filename.to_s)) } then :content_type
      end
      if problem
        redirect_to finance_fixed_asset_path(@asset, anchor: "asset-documents"), alert: t("billie.fixed_assets.documents.errors.#{problem}", count: FixedAsset::MAX_DOCUMENTS)
        return
      end
      files.each { |file| file.tempfile&.rewind }
      @asset.documents.attach(files)
      audit!("update", @asset, {}, {"documents" => files.map { |file| file.original_filename.to_s.first(100) }})
      redirect_to finance_fixed_asset_path(@asset, anchor: "asset-documents"), notice: t("billie.fixed_assets.documents.added", count: files.length)
    end

    def document
      attachment = @asset.documents.find(params[:document_id])
      blob = attachment.blob
      return head :not_found unless FixedAsset::DOCUMENT_TYPES.include?(blob.content_type)
      response.headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
      response.headers["X-Content-Type-Options"] = "nosniff"
      send_private_blob(blob, disposition: (params[:download] ? "attachment" : "inline"))
    end

    def detach
      attachment = @asset.documents.find(params[:document_id])
      name = attachment.blob.filename.to_s
      attachment.purge
      audit!("update", @asset, {"documents" => [name.first(100)]}, {})
      redirect_to finance_fixed_asset_path(@asset, anchor: "asset-documents"), status: :see_other, notice: t("billie.fixed_assets.documents.removed")
    end

    private

    def current_user_assets = FixedAsset.where(user_id: current_user.id)

    def current_user_categories = FixedAssetCategory.where(user_id: current_user.id).includes(:parent).order(:base_category, :parent_id, :name).to_a

    def load_asset
      @asset = current_user_assets.find(params[:id])
    end

    def lifecycle!(action, attributes)
      before = audit_values(@asset, FIELDS)
      if @asset.update(attributes)
        # Disposal and reinstatement are recorded as changes (the shared audit vocabulary has no own verbs).
        audit!(%w[archive unarchive].include?(action) ? action : "update", @asset, before, audit_values(@asset, FIELDS))
        redirect_to finance_fixed_asset_path(@asset), status: :see_other, notice: t("billie.fixed_assets.notices.#{action}", name: @asset.name)
      else
        redirect_to finance_fixed_asset_path(@asset), status: :see_other, alert: @asset.errors.full_messages.to_sentence
      end
    end

    def asset_params
      params.fetch(:fixed_asset, {}).permit(:name, :category, :custom_category_id, :usage, :currency, :ownership_percent, :location, :acquired_on,
        :purchase_price, :acquisition_costs, :depreciation_method, :useful_life_months, :residual_value, :include_in_net_worth, :note,
        :asset_type, :asset_use, :valuation_refresh, :valuation_auto_apply, details: {}, accounting: {})
    end

    def financing_params
      params.fetch(:financing, {}).permit(:choice, :loan_account_id, :allocation_percent, new_loan: %i[name lender balance original_principal rate payment loan_type]).to_h
    end

    def financing_error(error)
      code = error.respond_to?(:code) ? error.code : :invalid
      t("billie.fixed_assets.financing.errors.#{code}", default: error.message)
    end

    def comparables_param
      raw = params[:comparables]
      raw = raw.respond_to?(:values) ? raw.values : Array(raw)
      raw.first(FixedAssets::ValuationEngine::MAX_COMPARABLES).filter_map { |row| row.respond_to?(:permit) ? row.permit(:kind, :amount, :currency, :date, :label, :condition).to_h : nil }
    end

    # Idempotency for confirmed actions: the first submission of a key wins (per person, one day).
    # Propose + confirm one step through BillieCommand::Gateway. {status: :completed, undo_token:} or {status: :failed, code:}.
    def run_command(intent, parameters, request_id)
      urls = Ai::CommandTools.default_urls
      proposer = BillieCommand::Gateway.new(user: current_user, urls: urls)
      proposer.propose([{"intent" => intent, "parameters" => parameters}], request_id: request_id, label: intent, locale: I18n.locale.to_s, current_page: "fixed_assets")
      event = proposer.events.log.last || {}
      return {status: :failed, code: event.dig(:params, :code)} unless event[:event] == "command.confirmation_required" || event[:event] == "command.completed"
      if event[:event] == "command.confirmation_required"
        confirmer = BillieCommand::Gateway.new(user: current_user, urls: urls)
        confirmer.confirm(event[:execution_id], event.dig(:payload, "token") || event.dig(:payload, :token))
        event = confirmer.events.log.last || {}
      end
      return {status: :failed, code: event.dig(:params, :code)} unless event[:event] == "command.completed"
      {status: :completed, undo_token: event.dig(:payload, :undo, :token)}
    end

    def first_submission?(key)
      key = key.to_s
      return true unless key.match?(/\A[0-9a-f-]{16,64}\z/)
      Rails.cache.write("fixed-assets:idempotency:#{current_user.id}:#{key}", true, unless_exist: true, expires_in: 1.day)
    end

    # Choices shared by the Quick Add dialog, the new/edit pages and the Billie preview.
    def prepare_quick_add
      @loan_choices_all = current_user.finance_bank_accounts.active.ordered.select(&:liability?)
      @asset_types = FixedAssets::Taxonomy::TYPE_KEYS
      @ocr_available = Finance::LocalOcr.available?
      @ai_available = FixedAssets::Drafting.ai_available?(current_user)
      @categories ||= current_user_categories
    end

    # A Billie "create" action prefills the Quick Add form (the editable preview).
    def apply_draft_params(params)
      @draft_asset = current_user_assets.new(currency: @profile.currency, usage: "personal", category: "other")
      @draft_asset.assign_attributes(params.slice("name", "category", "currency", "location", "asset_type", "asset_use").select { |k, v| v.present? && (k != "asset_type" || FixedAssets::Taxonomy::TYPE_KEYS.include?(v)) })
      %w[purchase_price acquisition_costs].each { |f| (v = FixedAssets::Input.money(params[f])).is_a?(BigDecimal) && @draft_asset[f] = v }
      @draft_asset.acquired_on = FixedAssets::Input.date(params["acquired_on"]).then { |d| d.is_a?(Date) ? d : nil }
      @draft_initial = {current_value: FixedAssets::Input.money(params["current_value"]).then { |v| v.is_a?(BigDecimal) ? v : nil }, valued_on: finance_today}
      @draft_financing = params["financing_choice"]
    end

    # Money fields are parsed here so "1,234" is never cast to 1 and a blank stays unknown. Returns the fields
    # that could not be read (the caller adds them as errors after validating).
    def assign(asset)
      attributes = asset_params.to_h
      problems = []
      MONEY_FIELDS.each do |field|
        next unless attributes.key?(field)
        value = FixedAssets::Input.money(attributes[field])
        if value == :invalid
          attributes.delete(field)
          problems << field.to_sym
        else
          attributes[field] = value
        end
      end
      if attributes.key?("ownership_percent")
        value = FixedAssets::Input.money(attributes["ownership_percent"])
        if value == :invalid
          attributes.delete("ownership_percent")
          problems << :ownership_percent
        else
          attributes["ownership_percent"] = value || 100
        end
      end
      if attributes["category"].to_s.start_with?("custom:")
        custom = FixedAssetCategory.where(user_id: current_user.id).find_by(id: attributes["category"].delete_prefix("custom:"))
        attributes["category"] = custom&.base_category || "other"
        attributes["custom_category_id"] = custom&.id
      end
      if attributes.key?("custom_category_id")
        id = attributes["custom_category_id"].presence
        attributes["custom_category_id"] = id && FixedAssetCategory.where(user_id: current_user.id).find_by(id: id)&.id
      end
      attributes.delete("currency") if asset.persisted?
      asset.assign_attributes(attributes)
      problems
    end

    def initial_params
      raw = params.fetch(:initial, {}).permit(:current_value, :valued_on, :source, :method, :range_low, :range_high, :confidence, :comparable_count, :evidence)
      evidence = begin
        JSON.parse(raw[:evidence].to_s)
      rescue JSON::ParserError
        []
      end.then { |list| list.is_a?(Array) ? list.first(FixedAssets::ValuationEngine::MAX_COMPARABLES).select { |r| r.is_a?(Hash) } : [] }
      money = ->(v) { (x = FixedAssets::Input.money(v)).is_a?(BigDecimal) ? x : nil }
      {current_value: FixedAssets::Input.money(raw[:current_value]), valued_on: FixedAssets::Input.date(raw[:valued_on]), source: raw[:source],
       method: raw[:method], range_low: money.call(raw[:range_low]), range_high: money.call(raw[:range_high]), confidence: raw[:confidence],
       comparable_count: raw[:comparable_count].to_s.match?(/\A\d{1,4}\z/) ? raw[:comparable_count].to_i : nil, evidence: evidence}
    end

    def initial_flow_params
      raw_flows = params[:initial_flows]
      raw_flows = raw_flows.respond_to?(:values) ? raw_flows.values : Array(raw_flows)
      raw_flows.first(8).filter_map do |raw|
        raw = raw.respond_to?(:permit) ? raw.permit(:include, :kind, :amount, :frequency) : next
        next unless raw[:include] == "1"
        amount = FixedAssets::Input.money(raw[:amount])
        next unless amount.is_a?(BigDecimal) && amount.positive?
        kind = raw[:kind].presence_in(FixedAssetCashFlow::KINDS)
        frequency = raw[:frequency].presence_in(FixedAssetCashFlow::FREQUENCIES)
        {kind: kind, amount: amount, frequency: frequency, starts_on: finance_today} if kind && frequency
      end
    end

    def initial_valid?
      ok = true
      if @initial[:current_value] == :invalid || (@initial[:current_value].is_a?(BigDecimal) && @initial[:current_value].negative?)
        @asset.errors.add(:base, t("billie.fixed_assets.errors.value_invalid"))
        ok = false
      end
      if @initial[:valued_on] == :invalid || (@initial[:valued_on].is_a?(Date) && @initial[:valued_on] > finance_today)
        @asset.errors.add(:base, t("billie.fixed_assets.errors.valued_on_invalid"))
        ok = false
      end
      ok
    end

    def load_record_choices
      linked = @asset.liability_links.map(&:bank_account_id)
      @loan_choices = current_user.finance_bank_accounts.active.ordered.select(&:liability?).reject { |account| linked.include?(account.id) }
      @rule_accounts = current_user.finance_bank_accounts.active.ordered.to_a
      taken = FixedAssetTransaction.where(user_id: current_user.id).select(:transaction_id)
      scope = current_user.finance_transactions.live.where.not(id: taken).order(booked_on: :desc, id: :desc)
      if (query = params[:tq].to_s.squish.first(100)).present?
        term = "%#{Transaction.sanitize_sql_like(query.unicode_normalize(:nfkc))}%"
        scope = scope.where(<<~SQL.squish, term: term)
          normalize(finance_transactions.description, NFKC) ILIKE :term
          OR normalize(finance_transactions.original_description, NFKC) ILIKE :term
        SQL
      end
      @transaction_choices = scope.limit(25).to_a
    end

    def filtered(assets)
      f = @filters
      query = f[:q].unicode_normalize(:nfkc).downcase
      list = assets.select do |asset|
        (f[:status] == "all" || asset.status == f[:status]) &&
          (f[:category].nil? || asset.category == f[:category]) &&
          (f[:usage].nil? || asset.usage == f[:usage]) &&
          (f[:use].nil? || asset.asset_use == f[:use]) &&
          (query.blank? || [asset.name, asset.location, asset.custom_category&.name].compact.any? { |text| text.unicode_normalize(:nfkc).downcase.include?(query) })
      end
      convert = ->(asset, key) { (v = @portfolio.metrics_for(asset)[key]) && @portfolio.converter.convert(v, asset.currency, @portfolio.currency) }
      case f[:sort]
      when "name" then list.sort_by { |asset| asset.name.downcase }
      when "value" then list.sort_by { |asset| [convert.call(asset, :current_value) ? 0 : 1, -(convert.call(asset, :current_value) || 0)] }
      when "gain" then list.sort_by { |asset| [convert.call(asset, :unrealized_change) ? 0 : 1, -(convert.call(asset, :unrealized_change) || 0)] }
      when "acquired" then list.sort_by { |asset| [asset.acquired_on ? 0 : 1, asset.acquired_on || Date.new(9999)] }
      else list
      end
    end
  end
end
