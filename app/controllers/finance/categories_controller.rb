module Finance
  # The Categories page (docs/architecture/category-hierarchy.md): the person's category tree
  # (any depth, collapsed by default) with totals that roll up subcategories, adding a category under
  # any parent, renaming any category (defaults too), moving, reordering, hiding, deleting with a
  # destination, merging, "Add suggested categories", and the one-click "Categorize with AI" for
  # Uncategorized transactions (with the AI's proposed subcategories to approve or dismiss).
  class CategoriesController < BaseController
    DETAIL_LIMIT = 100
    # Same cap as the ledger batch action: one bulk-tag request touches at most this many transactions.
    MAX_BULK_TAG_TRANSACTIONS = 500
    # Review-queue outcomes other than Apply (#accept_review, unchanged): Dismiss ("I saw this, don't
    # ask again for this one" — no learning), Later (hidden until it elapses, not a learning signal
    # either) and Reject ("that category guess is wrong" — a real negative signal; see
    # #reject_suggestion!). Persisted through Finance::AssistantFeedback's existing per-profile jsonb
    # (namespace "categories_review:<id>"), the same reuse-not-a-new-table convention as
    # Finance::RecurringDetector's "discover:<id>" and Finance::RecurringMatcher's "recurring:<id>".
    REVIEW_OUTCOMES = %w[dismiss later reject].freeze
    REVIEW_OUTCOME_STATUS = {"dismiss" => "dismissed", "later" => "deferred", "reject" => "invalidated"}.freeze
    REVIEW_LATER_FOR = 1.day

    before_action :load_category, only: [:update, :destroy, :move, :reorder, :expand, :merge]
    helper_method :category_tree_json, :category_row_json, :proposal_json, :categories_endpoints, :page_json

    def index
      load_page
      respond_to do |format|
        format.html
        format.json { render json: page_json }
      end
    end

    def create
      attrs = params.fetch(:category, {}).permit(:name, :parent_name, :category_kind)
      category = Category.create_for!(current_user, name: attrs[:name], parent: attrs[:parent_name].presence, kind: attrs[:category_kind])
      AuditEvent.record!(user: current_user, action: "create", subject: ["Category", category.name], summary: category.name,
        changes: {"before" => {}, "after" => {"name" => category.name, "parent" => category.parent&.name}})
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: category.name), notice: I18n.t("billie.categories.created", name: category.name) }
        format.json { render json: {name: category.name}, status: :created }
      end
    rescue ActiveRecord::RecordInvalid => error
      fail_with(error.record)
    end

    def update
      old_name = @category.name
      if @category.rename!(params.dig(:category, :name))
        if old_name != @category.name
          AuditEvent.record!(user: current_user, action: "update", subject: ["Category", @category.name], summary: @category.name,
            changes: {"before" => {"name" => old_name}, "after" => {"name" => @category.name}})
        end
        respond_to do |format|
          format.html { redirect_to finance_categories_path(name: @category.name), notice: I18n.t("billie.categories.renamed", old: old_name, name: @category.name) }
          format.json { render json: {name: @category.name} }
        end
      else
        fail_with(@category)
      end
    end

    # Deletes a category. Entries (and remembered rules) move to `move_to`, by default its parent, or
    # Uncategorized for a top-level category. Its subcategories move up to its parent.
    def destroy
      target = params[:move_to].presence
      name = @category.name
      moved = @category.remove!(move_to: target)
      destination = target || @category.parent&.name || Transaction::UNCATEGORIZED
      AuditEvent.record!(user: current_user, action: "delete", subject: ["Category", name], summary: name,
        changes: {"before" => {"name" => name}, "after" => {"moved_to" => destination, "entries" => moved}})
      notice = (destination == Transaction::UNCATEGORIZED) ? I18n.t("billie.categories.deleted", name: name, count: moved) :
        I18n.t("billie.categories.deleted_into", name: name, into: destination, count: moved)
      respond_to do |format|
        format.html { redirect_to finance_categories_path, notice: notice }
        format.json { render json: {moved: moved, destination: destination} }
      end
    rescue Category::Invalid => error
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: @category.name), alert: category_error(error.code) }
        format.json { render json: {error: category_error(error.code)}, status: :unprocessable_entity }
      end
    end

    # Merges this category into another: like delete with that destination, and its subcategories
    # become the destination's subcategories.
    def merge
      target = Category.for_user(current_user).where("lower(name) = lower(?)", params[:into].to_s).first
      name = @category.name
      moved = @category.merge_into!(target)
      AuditEvent.record!(user: current_user, action: "merge", subject: ["Category", name], summary: name,
        changes: {"before" => {"name" => name}, "after" => {"moved_to" => target.name, "entries" => moved}})
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: target.name), notice: I18n.t("billie.ledger.categories.merged", name: name, into: target.name, count: moved) }
        format.json { render json: {name: target.name, moved: moved} }
      end
    rescue Category::Invalid => error
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: @category.name), alert: category_error(error.code) }
        format.json { render json: {error: category_error(error.code)}, status: :unprocessable_entity }
      end
    end

    # Moves a category (with its subcategories) under another one, or to the top level.
    def move
      parent_name = params[:parent_name].presence
      parent = parent_name && Category.for_user(current_user).where("lower(name) = lower(?)", parent_name).first
      raise Category::Invalid, :parent_invalid if parent_name && parent.nil?
      before = {"parent" => @category.parent&.name, "kind" => @category.category_kind}
      @category.move_to!(parent)
      AuditEvent.record!(user: current_user, action: "update", subject: ["Category", @category.name], summary: @category.name,
        changes: {"before" => before, "after" => {"parent" => parent&.name, "kind" => @category.category_kind}})
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: @category.name), notice: I18n.t("billie.ledger.categories.arranged", name: @category.name) }
        format.json { render json: {name: @category.name, parent: parent&.name} }
      end
    rescue Category::Invalid => error
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: @category.name), alert: category_error(error.code) }
        format.json { render json: {error: category_error(error.code)}, status: :unprocessable_entity }
      end
    end

    # One step up or down among its siblings.
    def reorder
      @category.reorder!((params[:direction] == "up") ? -1 : 1)
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: @category.name, anchor: "category-tree") }
        format.json { render json: {name: @category.name} }
      end
    end

    # Opening or closing a category's subcategories in the tree is remembered (default: closed).
    def expand
      # updated_at stays: expansion is a view preference and not part of what the apps sync.
      @category.update_columns(expanded: ActiveModel::Type::Boolean.new.cast(params[:expanded]) || false)
      respond_to do |format|
        format.json { head :no_content }
        format.html { redirect_to finance_categories_path(anchor: "category-tree") }
      end
    end

    # Where a category sits, from the details form: parent (any depth), kind (top-level only),
    # order among its siblings and the hidden flag.
    def arrange
      category = Category.for_user(current_user).where("lower(name) = lower(?)", params[:name].to_s).first
      return head(:not_found) unless category
      attrs = params.fetch(:arrangement, {}).permit(:parent_name, :category_kind, :sort_order, :hidden).to_h
      before = arrangement_of(category)
      Category.transaction do
        if attrs.key?("parent_name")
          parent = attrs["parent_name"].presence && Category.for_user(current_user).where("lower(name) = lower(?)", attrs["parent_name"]).first
          raise Category::Invalid, :parent_invalid if attrs["parent_name"].present? && parent.nil?
          category.move_to!(parent) if parent&.id != category.parent_id
        end
        if category.root? && !category.transfers_root? && attrs["category_kind"].present? && attrs["category_kind"] != category.category_kind
          category.change_kind!(attrs["category_kind"])
        end
        category.update!(sort_order: attrs["sort_order"].to_i.clamp(-999, 999)) if attrs.key?("sort_order")
        category.update!(hidden: ActiveModel::Type::Boolean.new.cast(attrs["hidden"]) || false) if attrs.key?("hidden")
      end
      Profile.where(user_id: current_user.id).touch_all
      AuditEvent.record!(user: current_user, action: "update", subject: ["Category", category.name], summary: category.name,
        changes: {"before" => before, "after" => arrangement_of(category.reload)})
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: category.name), notice: I18n.t("billie.ledger.categories.arranged", name: category.name) }
        format.json { render json: {name: category.name} }
      end
    rescue Category::Invalid => error
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: category.name), alert: category_error(error.code) }
        format.json { render json: {error: category_error(error.code)}, status: :unprocessable_entity }
      end
    rescue ActiveRecord::RecordInvalid
      respond_to do |format|
        format.html { redirect_to finance_categories_path(name: category.name), alert: I18n.t("billie.ledger.errors.parent_invalid") }
        format.json { render json: {error: I18n.t("billie.ledger.errors.parent_invalid")}, status: :unprocessable_entity }
      end
    end

    # Adds the default categories this person doesn't have yet (never renames, moves or duplicates).
    def add_suggested
      added = Category.add_suggested!(current_user)
      if added.any?
        AuditEvent.record!(user: current_user, action: "create", subject: ["Category", "suggested"], summary: I18n.t("billie.categories.suggested_summary"),
          changes: {"before" => {}, "after" => {"added" => added}})
      end
      notice = added.any? ? I18n.t("billie.categories.suggested_added", count: added.length) : I18n.t("billie.categories.suggested_none")
      respond_to do |format|
        format.html { redirect_to finance_categories_path(anchor: "category-tree"), notice: notice }
        format.json { render json: {added: added} }
      end
    end

    def ai_categorize
      result = AiCategorizer.new(user: current_user, consent: params[:consent] == "1").call
      notice = I18n.t("billie.categories.ai_done", count: result.updated, sent: result.sent)
      notice += " " + I18n.t("billie.categories.ai_remaining", count: result.remaining) if result.remaining.positive?
      notice += " " + I18n.t("billie.categories.proposals_waiting", count: result.proposals) if result.proposals.to_i.positive?
      # The run is one audited batch; the page offers to undo it right away (operation log has it too).
      flash[:ai_batch_id] = result.batch_id if result.batch_id
      redirect_to finance_categories_path(name: params[:name].presence), notice: notice
    rescue AiCategorizer::Error => error
      load_page
      flash.now[:alert] = error.message
      render :index, status: (error.code == :wait) ? :too_many_requests : :unprocessable_entity
    end

    # ---------- JSON-only actions for the React page (clients/universal/web/categories.tsx) ----------

    # The filtered, same-page transaction list the donut/bar/tags views, filters and drill-down all read
    # from (dedupe-safe: one row per transaction; the client sums spending itself, excluding `is_transfer`
    # rows and summing `amount_report_currency`, never raw `amount` across currencies).
    def transactions
      tree = CategoryTree.new(current_user)
      scope = filtered_transactions(tree)
      total = scope.count
      rows = scope.includes(:bank_account, :merchant, :project, :tags, statement: :bank_account).order(booked_on: :desc, id: :desc).limit(500).to_a
      currency = Fx::Preferences.new(current_user).read[:base_currency]
      valuation = Fx::LedgerValues.new(currency: currency)
      converted = valuation.grouped(current_user.finance_transactions.live.where(id: rows.map(&:id)), :id)
      render json: {
        rows: rows.map { |entry| transaction_json(entry, tree, converted[entry.id]) },
        total_count: total, shown_count: rows.length, report_currency: currency, missing_valuations: valuation.missing_ids.size
      }
    end

    # Uncategorized transactions nobody has reviewed yet (Categorizer.automatic: never a person's own
    # choice), minus whatever this person already dismissed/deferred/rejected (#review_feedback) —
    # those decisions persist across reloads and devices now, not just for one visit. A separate,
    # manual, per-row flow from "AI Suggestions" below — no AI call, no fabricated confidence or
    # counterparty: `suggested_category` is only ever a deterministic rule/knowledge match the same
    # Finance::Categorizer the importer itself uses would make right now (rules learned since import
    # catch up live; never an invented guess).
    def review_queue
      categorizer = Categorizer.new(user: current_user)
      visible_ids = review_queue_ids
      scope = Categorizer.automatic(current_user).where(id: visible_ids.first(200)).order(booked_on: :desc, id: :desc)
      rows = scope.includes(:bank_account, statement: :bank_account).to_a
      render json: {rows: rows.map { |entry| review_row_json(entry, categorizer) }, total_count: visible_ids.length}
    end

    # One row of the review queue, accepted with a category the person picked (their own choice, or a
    # `suggested_category` they agreed with — the request looks the same either way). Reuses
    # Finance::Ledger#update so this is audited and tracked exactly like an edit from the Transactions
    # page, including its existing Finance::Knowledge.review correction-evidence hook (actor "user",
    # verify_category: true) — Apply's positive learning signal already works and is unchanged here.
    def accept_review
      entry = current_user.finance_transactions.live.find(params[:id])
      category = params[:category].to_s
      tree = CategoryTree.new(current_user)
      return render json: {error: category_error(:category_unknown)}, status: :unprocessable_entity unless tree.include?(category) || category == Transaction::UNCATEGORIZED
      Ledger.new(current_user).update(entry, {category: category}, verify_category: true)
      render json: {id: entry.id.to_s, category: entry.reload.category}
    rescue Ledger::Invalid => error
      render json: {error: ledger_errors(error.codes)}, status: :unprocessable_entity
    end

    # Dismiss, Later or Reject (see REVIEW_OUTCOMES above) — everything a review-queue row can become
    # other than Apply. Never writes a category, so nothing here is a Ledger edit; Reject is the only
    # outcome with a learning effect, and it goes through the same correction-evidence ingestion a
    # manual recategorization already uses (#reject_suggestion!), not a new, parallel path.
    def review_feedback
      outcome = params[:outcome].to_s
      return render json: {error: category_error(:invalid_outcome)}, status: :unprocessable_entity unless REVIEW_OUTCOMES.include?(outcome)
      entry = current_user.finance_transactions.live.find(params[:id])
      reject_suggestion!(entry) if outcome == "reject"
      value = {"status" => REVIEW_OUTCOME_STATUS.fetch(outcome)}
      value["until"] = (Time.current + REVIEW_LATER_FOR).to_i * 1000 if outcome == "later"
      state = AssistantFeedback.apply(@profile, "categories_review:#{entry.id}", value)
      render json: {id: entry.id.to_s, outcome: outcome, state: AssistantFeedback.without_legacy(state)}
    rescue AssistantFeedback::Invalid
      render json: {error: category_error(:invalid_outcome)}, status: :unprocessable_entity
    end

    # Computes AI category suggestions (a real, audited, rate-limited request to the person's chosen
    # provider) without writing anything — the "AI Suggestions" preview-before-apply panel's data.
    def ai_preview
      return l4_preview if Nlp::L4Adapter.enabled?
      result = AiCategorizer.new(user: current_user, consent: params[:consent] == "1").preview
      render json: {rows: result.rows, sent: result.sent, remaining: result.remaining, proposals: result.proposals,
                    model: result.model, usage_event_id: result.usage_event_id}
    rescue AiCategorizer::Error => error
      render json: {error: error.message, code: error.code}, status: (error.code == :wait) ? :too_many_requests : :unprocessable_entity
    end

    # Applies only the rows the person left checked (and possibly re-categorized) in that panel.
    def ai_apply
      return l4_apply if Nlp::L4Adapter.enabled? && params[:l4].to_s == "1"
      permitted = params.permit(assignments: [:category, {ids: []}]).to_h
      assignments = Array(permitted["assignments"]).map(&:symbolize_keys)
      applied = AiCategorizer.apply!(user: current_user, assignments: assignments, model: params[:model].presence || "openai",
        usage_event_id: params[:usage_event_id].presence)
      render json: {updated: applied[:updated], batch_id: applied[:batch_id]}
    rescue AiCategorizer::Error => error
      render json: {error: error.message}, status: :unprocessable_entity
    end

    # Development-only L4 path (BILLIE_NLP_L4=1, ADR-008): the same preview panel, filled with proposals for the lines
    # the deterministic layers left open (never locked rows, accounting movements or confident results). With the flag
    # off this is never reached. A provider failure leaves every line Uncategorized and reports the error code.
    def l4_preview
      result = Nlp::L4Adapter.new(user: current_user, consent: params[:consent] == "1").preview
      if result.error
        return render json: {error: result.error.to_s, code: result.error, l4: true, rows: [], sent: result.sent},
          status: ((result.error == :wait) ? :too_many_requests : :unprocessable_entity)
      end
      render json: {rows: result.rows, sent: result.sent, remaining: result.remaining, proposals: 0, l4: true,
                    cached: result.cached, skipped: result.skipped, rejected: result.rejected, model: result.rows.first&.dig(:model),
                    usage_event_id: result.rows.filter_map { |row| row[:usage_event_id] }.first}
    rescue AiCategorizer::Error => error
      render json: {error: error.message, code: error.code, l4: true}, status: ((error.code == :wait) ? :too_many_requests : :unprocessable_entity)
    end

    # Applies the kept L4 rows through the existing audited, undoable apply path (AiCategorizer.apply!).
    def l4_apply
      permitted = params.permit(assignments: [:category, :model, :usage_event_id, {ids: []}]).to_h
      rows = Array(permitted["assignments"]).map(&:symbolize_keys)
      applied = Nlp::L4Adapter.apply!(user: current_user, rows: rows)
      render json: {updated: applied[:updated], batch_id: applied[:batch_ids].first, batch_ids: applied[:batch_ids]}
    rescue AiCategorizer::Error => error
      render json: {error: error.message}, status: :unprocessable_entity
    end

    def tags_index
      tags = current_user.finance_tags.ordered.to_a
      counts = TransactionTag.joins(:finance_transaction).where(finance_transactions: {user_id: current_user.id, deleted_at: nil, superseded_by_id: nil}).group(:tag_id).count
      render json: {tags: tags.map { |tag| {id: tag.id.to_s, name: tag.name, count: counts[tag.id].to_i} }}
    end

    def create_tag
      tag = current_user.finance_tags.new(name: params[:name].to_s.squish, sort_order: (current_user.finance_tags.maximum(:sort_order) || 0) + 1)
      if tag.save
        audit!("create", tag, {}, {"name" => tag.name})
        render json: {id: tag.id.to_s, name: tag.name}, status: :created
      else
        render json: {error: tag.errors.full_messages.to_sentence}, status: :unprocessable_entity
      end
    end

    def rename_tag
      tag = current_user.finance_tags.find(params[:id])
      before = {"name" => tag.name}
      if tag.update(name: params[:name].to_s.squish)
        audit!("update", tag, before, {"name" => tag.name})
        render json: {id: tag.id.to_s, name: tag.name}
      else
        render json: {error: tag.errors.full_messages.to_sentence}, status: :unprocessable_entity
      end
    end

    def destroy_tag
      tag = current_user.finance_tags.find(params[:id])
      count = TransactionTag.where(tag_id: tag.id).count
      tag.destroy!
      audit!("delete", tag, {"name" => tag.name, "entries" => count}, {})
      render json: {id: tag.id.to_s}
    end

    # Bulk-applies one tag to every selected transaction in one action (not one request per row).
    def apply_tag
      tag = current_user.finance_tags.find(params[:id])
      ids = Array(params[:transaction_ids]).first(MAX_BULK_TAG_TRANSACTIONS).map(&:to_i)
      scope = current_user.finance_transactions.live.where(id: ids)
      applied = scope.pluck(:id).count { |id| TransactionTag.find_or_create_by(transaction_id: id, tag_id: tag.id) }
      render json: {tag: tag.name, applied: applied}
    end

    private

    def load_category
      @category = Category.for_user(current_user).find(params[:id])
    end

    # Date range, account(s), type, category (+ its subtree), tags (match any/all), merchant, project,
    # currency — the Categories page's filter bar. Params are plain query params (GET), not a form object.
    def filtered_transactions(tree)
      scope = current_user.finance_transactions.live
      if params[:date_from].present?
        date = begin
          Date.iso8601(params[:date_from])
        rescue
          nil
        end
        scope = scope.where(booked_on: date..) if date
      end
      if params[:date_to].present?
        date = begin
          Date.iso8601(params[:date_to])
        rescue
          nil
        end
        scope = scope.where(booked_on: ..date) if date
      end
      account_ids = Array(params[:account_id]).reject(&:blank?)
      scope = scope_for_accounts(scope, account_ids) if account_ids.any?
      case params[:type].presence
      when "income" then scope = scope.income_kind
      when "expense" then scope = scope.where(kind: "expense")
      when "transfer" then scope = scope.where(kind: "transfer")
      end
      if params[:category].present? && (tree.include?(params[:category]) || params[:category] == Transaction::UNCATEGORIZED)
        scope = scope.where(category: tree.subtree(params[:category]))
      end
      tag_names = Array(params[:tags]).reject(&:blank?)
      if tag_names.any?
        tag_ids = current_user.finance_tags.where(name: tag_names).pluck(:id)
        if params[:tag_mode] == "all"
          tag_ids.each { |tag_id| scope = scope.where(id: TransactionTag.where(tag_id: tag_id).select(:transaction_id)) }
        elsif tag_ids.any?
          scope = scope.where(id: TransactionTag.where(tag_id: tag_ids).select(:transaction_id))
        else
          scope = scope.none
        end
      end
      scope = scope.where(merchant_id: params[:merchant_id]) if params[:merchant_id].present?
      scope = scope.where(project_id: params[:project_id]) if params[:project_id].present?
      if params[:currency].present?
        currency_account_ids = current_user.finance_bank_accounts.where(currency: params[:currency]).pluck(:id)
        scope = scope_for_accounts(scope, currency_account_ids)
      end
      scope
    end

    # A statement-imported entry carries its account via `statement.bank_account`, not its own
    # `bank_account_id` (only set for manually-added or API entries — same split
    # Finance::TransactionsController's own filtering and CSV export already rely on). Matches either.
    def scope_for_accounts(scope, account_ids)
      statement_ids = Statement.where(bank_account_id: account_ids).select(:id)
      scope.where("finance_transactions.bank_account_id IN (?) OR finance_transactions.statement_id IN (?)", account_ids, statement_ids)
    end

    def effective_account(entry)
      entry.bank_account || entry.statement&.bank_account
    end

    def transaction_json(entry, tree, converted_amount)
      account = effective_account(entry)
      {id: entry.id.to_s, description: entry.description, original_description: entry.original_description,
       amount: entry.amount.to_s, currency: account&.currency, amount_report_currency: converted_amount&.to_s,
       booked_on: entry.booked_on&.iso8601, category: entry.category, tags: entry.tags.map(&:name),
       merchant_name: entry.merchant&.name, project_name: entry.project&.name, account_id: account&.id&.to_s,
       account_name: account&.name, kind: entry.kind, excluded: entry.excluded,
       is_transfer: entry.kind == "transfer" || tree.kind_of(entry.category) == "transfer", note: entry.note}
    end

    # No fabricated confidence, counterparty or "likely a transfer" guess: only the transaction's real
    # fields. A P2P-style entry (Venmo/Zelle text in the description) shows exactly what it shows anyone
    # else — if that is only "Uncategorized", the panel says so instead of inventing detail.
    # `suggested_category`: a live, deterministic (no AI) re-run of the same categorizer the importer
    # used — null unless rules/knowledge learned since this row was imported now have an answer.
    def review_row_json(entry, categorizer)
      account = effective_account(entry)
      guess = categorizer.categorize(entry.original_description, entry.amount, account_type: account&.account_type)
      {id: entry.id.to_s, description: entry.description, original_description: entry.original_description,
       amount: entry.amount.to_s, currency: account&.currency, booked_on: entry.booked_on&.iso8601,
       direction: entry.amount.positive? ? "in" : "out", account_name: account&.name, note: entry.note,
       kind: entry.kind, suggested_category: (guess == Transaction::UNCATEGORIZED) ? nil : guess}
    end

    # This person's own prior Dismiss/Later/Reject decisions for review-queue rows (Finance::
    # AssistantFeedback's per-profile jsonb; see REVIEW_OUTCOMES above). Loaded once per request.
    def review_state
      @review_state ||= AssistantFeedback.without_legacy(@profile.assistant_state)
    end

    def review_hidden?(id)
      entry = review_state["categories_review:#{id}"]
      return false unless entry.is_a?(Hash)
      return true if %w[dismissed invalidated].include?(entry["status"])
      entry["status"] == "deferred" && entry["until"].to_i > Time.current.to_i * 1000
    end

    # Automatic (Uncategorized) rows minus whatever this person already dismissed/deferred/rejected —
    # the actual count behind both the review queue itself and the header's "N need a category" badge
    # (#page_json's review_count), so the two never disagree.
    def review_queue_ids
      Categorizer.automatic(current_user).order(booked_on: :desc, id: :desc).pluck(:id).reject { |id| review_hidden?(id) }
    end

    # Reject's negative learning signal: the person is saying `suggested_category` (or whatever a
    # merchant rule/personal knowledge currently implies for this merchant) is wrong. Hooks into the
    # exact correction-evidence machinery a manual recategorization already feeds — Finance::
    # MerchantRule (deleted, same as Settings' own "forget this rule" action) and Finance::Knowledge
    # (Finance::Knowledge.review, the same call Finance::Ledger#update makes after a person edits a
    # category — here with the entry's category left at Uncategorized, so it only revokes the personal
    # knowledge candidate for this merchant and proposes nothing new). No new table, no new learning path.
    def reject_suggestion!(entry)
      tree = CategoryTree.new(current_user)
      key = Categorizer.merchant_key(entry.original_description)
      if key
        rule = MerchantRule.where(user_id: current_user.id, merchant_key: key, income: entry.amount.positive?).first
        if rule
          audit!("delete", rule, {"merchant_key" => rule.merchant_key, "category" => rule.category}, {}, summary: rule.merchant_key)
          rule.destroy!
        end
      end
      current_user.with_lock { Knowledge.review(current_user, entry, tree) }
    end

    def category_tree_json(tree)
      stats = @category_rows.index_by { |row| row[:name] }
      build = lambda do |node|
        row = stats[node.name] || {}
        {id: @category_records[node.name]&.id&.to_s, name: node.name, kind: node.kind, depth: node.depth, hidden: node.hidden, custom: node.key.nil?,
         count: row[:count].to_i, spent: row[:spent].to_s, received: row[:received].to_s, share: row[:share],
         last_on: row[:last_on]&.iso8601, children: node.children.map { |child| build.call(child) }}
      end
      tree.roots.map { |root| build.call(root) }
    end

    def category_row_json(row)
      {id: @category_records[row[:name]]&.id&.to_s, name: row[:name], depth: row[:depth], custom: row[:custom], count: row[:count].to_i, spent: row[:spent].to_s,
       received: row[:received].to_s, share: row[:share], last_on: row[:last_on]&.iso8601}
    end

    def proposal_json(proposal)
      {id: proposal.id, parent_name: proposal.parent_name, name: proposal.name, count: proposal.transaction_ids.length,
       examples: proposal.texts.first(3)}
    end

    # Every endpoint the React bundle calls, so it never hardcodes a URL. "__ID__" is replaced per-row
    # client-side (same convention as clients/universal/web/recurring.tsx's endpoints map).
    def categories_endpoints
      {
        index: finance_categories_path(format: :json),
        create: finance_categories_path,
        update: finance_category_path("__ID__"),
        destroy: finance_category_path("__ID__"),
        move: move_finance_category_path("__ID__"),
        reorder: reorder_finance_category_path("__ID__"),
        merge: merge_finance_category_path("__ID__"),
        arrange: arrange_finance_categories_path,
        add_suggested: add_suggested_finance_categories_path,
        expand: expand_finance_category_path("__ID__", format: :json),
        transactions: finance_categories_transactions_path,
        review: finance_categories_review_path,
        accept_review: finance_accept_categories_review_path("__ID__"),
        review_feedback: finance_categories_review_feedback_path("__ID__"),
        ai_preview: finance_categories_ai_preview_path,
        ai_apply: finance_categories_ai_apply_path,
        tags: finance_categories_tags_list_path,
        create_tag: finance_categories_create_tag_path,
        rename_tag: finance_categories_rename_tag_path("__ID__"),
        destroy_tag: finance_categories_destroy_tag_path("__ID__"),
        apply_tag: finance_categories_apply_tag_path("__ID__"),
        approve_proposal: approve_finance_category_proposal_path("__ID__"),
        dismiss_proposal: dismiss_finance_category_proposal_path("__ID__"),
        undo: finance_undo_activity_path("__ID__"),
        assistant_stream: finance_assistant_stream_path,
        # Drill-down's "Open in Transactions" (spec item 6): the real Transactions page, filtered to this
        # category — "__CATEGORY__" is replaced client-side with the selected category name.
        open_in_transactions: finance_transactions_path(category: "__CATEGORY__")
      }
    end

    def page_json
      tag_counts = TransactionTag.joins(:finance_transaction).where(finance_transactions: {user_id: current_user.id, deleted_at: nil, superseded_by_id: nil}).group(:tag_id).count
      {
        tree: category_tree_json(@tree), category_rows: @category_rows.map { |row| category_row_json(row) },
        uncategorized_count: @uncategorized_count, proposals: @proposals.map { |proposal| proposal_json(proposal) },
        missing_suggestions: @missing_suggestions, ai_available: @ai_available, report_currency: @report_currency,
        spending_mix: @spending_mix, spending_monthly: @spending_monthly,
        review_count: review_queue_ids.length, locale: I18n.locale, today: finance_today.iso8601,
        accounts: @accounts.map { |a| {id: a.id.to_s, name: a.name, currency: a.currency} },
        merchants: @merchants.map { |m| {id: m.id.to_s, name: m.name} },
        projects: @projects.map { |p| {id: p.id.to_s, name: p.name} },
        tags: @tag_rows.map { |tag| {id: tag.id.to_s, name: tag.name, count: tag_counts[tag.id].to_i} },
        endpoints: categories_endpoints
      }
    end

    def arrangement_of(category)
      {"parent" => category.parent&.name, "kind" => category.category_kind, "sort_order" => category.sort_order, "hidden" => category.hidden}
    end

    def category_error(code)
      I18n.t("billie.categories.errors.#{code}", default: I18n.t("billie.ledger.errors.#{code}", default: I18n.t("billie.ledger.errors.generic")))
    end

    def fail_with(category)
      respond_to do |format|
        format.html do
          load_page
          flash.now[:alert] = error_message(category)
          render :index, status: :unprocessable_entity
        end
        format.json { render json: {error: error_message(category)}, status: :unprocessable_entity }
      end
    end

    def error_message(category)
      return I18n.t("billie.categories.errors.too_many", count: Category::MAX_PER_USER) if category.errors.of_kind?(:base, :too_many)
      return I18n.t("billie.categories.errors.blank") if category.errors.of_kind?(:name, :blank)
      return I18n.t("billie.categories.errors.too_long", count: Category::MAX_LENGTH) if category.errors.of_kind?(:name, :too_long)
      return I18n.t("billie.categories.errors.reserved") if category.errors.of_kind?(:name, :reserved)
      return I18n.t("billie.ledger.errors.parent_invalid") if category.errors.include?(:parent) || category.errors.include?(:category_kind)
      I18n.t("billie.categories.errors.taken")
    end

    def load_page
      @tree = CategoryTree.new(current_user)
      @category_records = Category.where(user_id: current_user.id).index_by(&:name)
      names = @tree.names
      # Spending by kind: expenses minus refunds; income only from income entries (not refunds or repayments).
      @report_currency = Fx::Preferences.new(current_user).read[:base_currency]
      valuation = Fx::LedgerValues.new(currency: @report_currency)
      all = current_user.finance_transactions.live
      spent = valuation.grouped(all.included.expense_kind, :category)
      income = valuation.grouped(all.included.income_kind, :category)
      @missing_valuations = valuation.missing_ids.size
      direct = all.group(:category).pluck(:category, Arel.sql("COUNT(*)"), Arel.sql("MAX(booked_on)"))
        .to_h { |name, count, last| [name, {count: count, spent: -spent[name], received: income[name], last_on: last}] }
      # A category's totals are its own entries plus its descendants' (roll-up).
      stats = names.to_h do |name|
        rows = @tree.subtree(name).filter_map { |member| direct[member] }
        [name, {count: rows.sum { |row| row[:count] }, spent: rows.sum(BigDecimal(0)) { |row| row[:spent] },
                received: rows.sum(BigDecimal(0)) { |row| row[:received] }, last_on: rows.filter_map { |row| row[:last_on] }.max}]
      end
      @direct_stats = direct
      transfer_names = @tree.transfer_names.to_set
      counted_spending = direct.except(*transfer_names).sum { |_name, row| row[:spent] }
      @category_rows = names.map do |name|
        row = stats.fetch(name)
        share = (!transfer_names.include?(name) && counted_spending.positive? && row[:spent].positive?) ? (row[:spent] / counted_spending) : nil
        node = @tree.node(name)
        row.merge(name: name, record: @category_records[name], custom: node && node.key.nil?, depth: node&.depth || 0, share: share)
      end
      @uncategorized_count = direct.dig(Transaction::UNCATEGORIZED, :count).to_i
      breakdown = SpendingBreakdown.new(user: current_user)
      @spending_mix = breakdown.mix
      @spending_monthly = breakdown.monthly
      @spending_tones = names.to_h { |name| [name, breakdown.tone(@tree.root_of(name))] }
      @selected = @tree.include?(params[:name]) ? params[:name] : nil
      if @selected
        @selected_record = @category_records[@selected]
        @selected_tone = breakdown.tone(@tree.root_of(@selected))
        @selected_trend = breakdown.trend(@selected)
        @selected_merchants = breakdown.top_merchants(@selected)
        scope = current_user.finance_transactions.live.where(category: @tree.subtree(@selected))
        @selected_row = @category_rows.find { |row| row[:name] == @selected }
        @selected_transactions = scope.includes(:statement).recent_first.limit(DETAIL_LIMIT).to_a
      end
      @proposals = current_user.finance_category_proposals.pending.order(:id).to_a
      @missing_suggestions = @tree.missing_defaults.length
      @ai_available = AiCategorizer.available?(current_user)
      @accounts = current_user.finance_bank_accounts.ordered.to_a
      @merchants = current_user.finance_merchants.ordered.to_a
      @projects = current_user.finance_projects.ordered.to_a
      @tag_rows = current_user.finance_tags.ordered.to_a
    end
  end
end
