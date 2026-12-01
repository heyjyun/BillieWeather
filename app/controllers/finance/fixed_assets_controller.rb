module Finance
  # Fixed Assets (docs/architecture/fixed-assets.md): the overview and list of the person's physical assets,
  # one asset's page, creating (by hand, from a sentence or from a document, always confirmed by the person),
  # editing, archiving, disposing, deleting, and the asset's documents. Every query is scoped to
  # current_user; another person's asset is a 404. Valuations, loans, income and costs, transaction links
  # and custom categories are in FixedAssetRecordsController.
  class FixedAssetsController < BaseController
    FIELDS = %w[name category custom_category_id usage currency ownership_percent location acquired_on purchase_price acquisition_costs
      depreciation_method useful_life_months residual_value include_in_net_worth note archived_at disposed_on disposal_price disposal_costs].freeze
    MONEY_FIELDS = %w[purchase_price acquisition_costs residual_value].freeze
    STATUSES = %w[active archived disposed all].freeze
    SORTS = %w[manual name value gain acquired].freeze

    before_action :load_asset, only: [:show, :edit, :update, :destroy, :archive, :unarchive, :dispose, :reinstate, :insight, :attach, :document, :detach]

    def index
      @portfolio = FixedAssets::Portfolio.for(current_user)
      @filters = {q: params[:q].to_s.squish.first(100), category: params[:category].presence_in(FixedAsset::CATEGORIES),
                  usage: params[:usage].presence_in(FixedAsset::USAGES), status: params[:status].presence_in(STATUSES) || "active",
                  sort: params[:sort].presence_in(SORTS) || "manual"}
      @assets = filtered(@portfolio.assets)
      @insights = FixedAssets::Insights.new(portfolio: @portfolio).observations
      @categories = current_user_categories
    end

    def show
      @portfolio = FixedAssets::Portfolio.for(current_user)
      @asset = @portfolio.assets.find { |asset| asset.id == @asset.id }
      @metrics = @portfolio.metrics_for(@asset)
      @observations = FixedAssets::Insights.new(portfolio: @portfolio).for_asset(@asset)
      load_record_choices
    end

    def new
      @asset = current_user_assets.new(currency: @profile.currency, category: params[:category].presence_in(FixedAsset::CATEGORIES) || "real_estate", usage: "personal")
      @initial = {valued_on: finance_today}
      @categories = current_user_categories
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
      saved = FixedAsset.transaction do
        problems = assign(@asset)
        @asset.valid?
        problems.each { |field| @asset.errors.add(field, :not_a_number) }
        initial_valid?
        raise ActiveRecord::Rollback unless @asset.errors.empty?
        @asset.save!
        if @initial[:current_value]
          @asset.valuations.create!(user: current_user, amount: @initial[:current_value], valued_on: @initial[:valued_on] || finance_today,
            source: @initial[:source].presence_in(FixedAssetValuation::SOURCES) || "manual")
        end
        @initial_flows.each { |flow| @asset.cash_flows.create!(flow.merge(user: current_user)) }
        audit!("create", @asset, {}, audit_values(@asset, FIELDS))
        true
      end
      if saved
        redirect_to finance_fixed_asset_path(@asset), notice: t("billie.fixed_assets.notices.created", name: @asset.name)
      else
        render :new, status: :unprocessable_entity
      end
    end

    def edit
      @categories = current_user_categories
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
      lifecycle!("dispose", disposed_on: day, disposal_price: price, disposal_costs: costs)
    end

    def reinstate = lifecycle!("reinstate", disposed_on: nil, disposal_price: nil, disposal_costs: nil)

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
      send_data blob.download, type: blob.content_type, disposition: (params[:download] ? "attachment" : "inline"), filename: blob.filename.to_s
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
        :purchase_price, :acquisition_costs, :depreciation_method, :useful_life_months, :residual_value, :include_in_net_worth, :note)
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
      if attributes.key?("custom_category_id")
        id = attributes["custom_category_id"].presence
        attributes["custom_category_id"] = id && FixedAssetCategory.where(user_id: current_user.id).find_by(id: id)&.id
      end
      attributes.delete("currency") if asset.persisted?
      asset.assign_attributes(attributes)
      problems
    end

    def initial_params
      raw = params.fetch(:initial, {}).permit(:current_value, :valued_on, :source)
      {current_value: FixedAssets::Input.money(raw[:current_value]), valued_on: FixedAssets::Input.date(raw[:valued_on]), source: raw[:source]}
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
      linked = FixedAssetLiability.where(user_id: current_user.id).pluck(:bank_account_id)
      @loan_choices = current_user.finance_bank_accounts.active.ordered.select(&:liability?).reject { |account| linked.include?(account.id) }
      @rule_accounts = current_user.finance_bank_accounts.active.ordered.to_a
      taken = FixedAssetTransaction.where(user_id: current_user.id).select(:transaction_id)
      scope = current_user.finance_transactions.live.where.not(id: taken).order(booked_on: :desc, id: :desc)
      if (query = params[:tq].to_s.squish.first(100)).present?
        scope = scope.where("finance_transactions.description ILIKE :q OR finance_transactions.original_description ILIKE :q", q: "%#{ActiveRecord::Base.sanitize_sql_like(query)}%")
      end
      @transaction_choices = scope.limit(25).to_a
    end

    def filtered(assets)
      f = @filters
      list = assets.select do |asset|
        (f[:status] == "all" || asset.status == f[:status]) &&
          (f[:category].nil? || asset.category == f[:category]) &&
          (f[:usage].nil? || asset.usage == f[:usage]) &&
          (f[:q].blank? || [asset.name, asset.location, asset.custom_category&.name].compact.any? { |text| text.downcase.include?(f[:q].downcase) })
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
