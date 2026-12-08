module Finance
  class BaseController < ApplicationController
    layout "billie"
    before_action :authenticate_user!
    before_action :warm_page_queries
    before_action :load_finance_profile
    before_action :require_available_module
    before_action :refuse_in_demo, if: -> { current_user&.demo? }
    helper_method :finance_today, :manual_mode?, :module_enabled?, :module_in_sidebar?, :sidebar_modules, :hidden_modules, :current_module_id, :module_revision, :sidebar_order_revision, :sidebar_categories, :library_categories, :sidebar_order, :sidebar_layout, :category_name, :custom_category?, :customizable_categories
    after_action :prevent_financial_page_caching
    after_action :preserve_flash_for_turbo_reload

    private

    # Explore Demo (Finance::DemoAccount): real financial documents, account capture, sync and sign-in credentials
    # need a real account. Everything else works on the visitor's own synthetic data.
    DEMO_BLOCKED = {
      "statements" => %w[create preview], "statement_drafts" => :all, "receipts" => %w[create],
      "account_captures" => :all, "capture_tokens" => :all, "local_devices" => :all, "settings" => %w[password password_reset]
    }.freeze

    def refuse_in_demo
      blocked = DEMO_BLOCKED[controller_name]
      return unless blocked == :all || blocked&.include?(action_name)
      message = I18n.t("billie.demo.sign_up_required")
      respond_to do |format|
        format.json { render json: {error: "demo_sign_up_required"}, status: :forbidden }
        format.any { redirect_to new_user_registration_path, alert: message }
      end
    end

    # Manual Mode (see Finance::ManualWorkspace). Off until the person turns it on, so the first visit
    # always shows the simple, automation-first interface.
    def manual_mode?
      session[ManualWorkspace::SESSION_KEY] == "manual"
    end

    # Feature Library (Finance::ModuleCatalog). The sidebar is navigation, not permission: a module
    # hidden from the sidebar still opens, saves and processes exactly as before.
    def module_choices
      @module_choices ||= ModuleCatalog.choices_for(current_user)
    end

    # Whether the module can be used on the website (it is available here). Independent of the sidebar.
    def module_enabled?(id) = ModuleCatalog.enabled?(id)

    def module_in_sidebar?(id) = ModuleCatalog.sidebar_visible?(id, module_choices)

    def module_revision(id) = module_choices.dig(id, "revision") || 0

    # The saved order, its revision and the category structure come from one row (Finance::SidebarOrder).
    def sidebar_order_row
      return @sidebar_order_row if defined?(@sidebar_order_row)
      @sidebar_order_row = SidebarOrder.find_by(user_id: current_user.id)
    end

    def sidebar_order
      @sidebar_order ||= sidebar_order_row&.module_keys || []
    end

    def sidebar_order_revision = @sidebar_order_revision ||= sidebar_order_row&.revision || 0

    # Custom categories, renamed categories and moved features (ModuleCatalog.normalize_layout).
    def sidebar_layout
      @sidebar_layout ||= sidebar_order_row&.normalized_layout || ModuleCatalog.empty_layout
    end

    # The person's name for a category, else its translated catalog label.
    def category_name(id) = ModuleCatalog.category_name(id, sidebar_layout) || t("billie.modules.groups.#{id}", default: id.to_s)

    def custom_category?(id) = ModuleCatalog.custom_category?(id, sidebar_layout)

    # Categories listed in Sidebar customization here: those with a feature available here, custom ones
    # (even empty, so features can be moved in) and catalog ones whose features were all moved away.
    def customizable_categories(arranged = library_categories)
      arranged.select { |_, definitions| definitions.any?(&:available?) || definitions.empty? }
    end

    def sidebar_modules = ModuleCatalog.sidebar_modules(module_choices, order: sidebar_order, layout: sidebar_layout)

    # The sidebar by category ([[group, definitions]], empty categories left out). Settings › Appearance
    # decides on this device whether the headings show (Grouped, the default) or not (Flat).
    def sidebar_categories = ModuleCatalog.sidebar_categories(module_choices, order: sidebar_order, layout: sidebar_layout)

    # Every grouped module by category, in the person's order (the Feature Library).
    # Includes custom categories and categories whose features were all moved away (they may be empty).
    def library_categories = ModuleCatalog.arrange_categories(sidebar_order, sidebar_layout)

    def hidden_modules = ModuleCatalog.hidden_modules(module_choices)

    def current_module_id = ModuleCatalog.module_for_controller(controller_name)

    # Only a module that is not built for the website (coming soon / app only) is refused. Every route
    # in CONTROLLER_MODULES belongs to an available module today, so this guards future catalog edits.
    def require_available_module
      id = current_module_id
      return if id.nil? || module_enabled?(id)
      respond_to do |format|
        format.json { render json: {error: "module_not_available", module: id}, status: :not_found }
        format.any { head :not_found }
      end
    end

    def ledger
      @ledger ||= Ledger.new(current_user)
    end

    # "All set, Jyun! Your statement has been imported." followed by the import's own details.
    def imported_notice(details)
      "#{helpers.personal_message(:import_done, current_user)} #{details}"
    end

    # Human messages for Finance::Ledger / Finance::Domain validation codes (shared with the apps).
    def ledger_errors(codes)
      Array(codes).map { |code| I18n.t("billie.ledger.errors.#{code}", default: I18n.t("billie.ledger.errors.generic")) }.uniq.to_sentence
    end

    def audit!(action, subject, before = {}, after = {}, summary: nil)
      changed = (before.keys | after.keys).reject { |key| before[key] == after[key] }
      AuditEvent.record!(user: current_user, action: action, subject: subject, summary: summary || subject.try(:display_name) || subject.try(:name),
        changes: {"before" => before.slice(*changed), "after" => after.slice(*changed)})
    end

    def audit_values(record, fields)
      record.attributes.slice(*fields).transform_values { |value|
        if value.is_a?(BigDecimal)
          value.to_s("F")
        else
          (value.respond_to?(:iso8601) ? value.iso8601 : value)
        end
      }
    end

    # Counts for the manual workspace's review lists (income to check, possible duplicates, trash).
    def ledger_review_counts
      income = current_user.finance_transactions.live.where(kind: "income").where.not("jsonb_exists(user_locked_fields, 'kind')")
        .includes(:bank_account, statement: :bank_account).limit(2000).count do |entry|
          Domain.suspect_income(kind: entry.kind, amount: entry.amount, account_type: entry.account_type, description: entry.original_description)
        end
      duplicates = current_user.finance_transaction_links.suggested.where(link_type: "duplicate_of").joins(:from_transaction).where(finance_transactions: {deleted_at: nil, superseded_by_id: nil}).count
      {income: income, duplicates: duplicates, trash: current_user.finance_transactions.trashed.count}
    end

    # Today's date where the person lives, so "this month" means the same thing on every page.
    def finance_today
      current_user.finance_today
    end

    # Production's database is a network hop away (~22 ms per round trip), so the reads every finance page
    # starts with, and the page's own independent reads (#page_queries), are sent together in one round trip.
    # Their results go into this request's query cache; the code that uses them is unchanged and finds them
    # there (BillieQueryPipeline). Reads only, on GET; a relation that matches nothing later costs server
    # work, never correctness. test/performance/query_budget_test.rb keeps the round trips counted.
    def warm_page_queries
      return unless current_user && (request.get? || request.head?)
      BillieQueryPipeline.warm(shell_queries, page_queries)
    rescue => error
      Rails.logger.warn("[warm_page_queries] #{controller_name}##{action_name}: #{error.class}")
    end

    # load_finance_profile, load_account_balances (BalanceSync; not in a controller with its own
    # load_finance_profile, which does not synchronize balances) and, on pages, the sidebar.
    def shell_queries
      user = current_user
      queries = [Profile.where(user: user).limit(1)]
      if method(:load_finance_profile).owner == Finance::BaseController
        queries += [user.finance_bank_accounts.order(:bank_name, :name, :last4), Statement.where(user_id: user.id)]
      end
      queries += [ModulePreference.for_sidebar(user), SidebarOrder.where(user_id: user.id).limit(1)] if request.format.html?
      queries
    end

    # A page's own reads that depend only on the signed-in person: relations identical to the ones it runs.
    def page_queries = []

    def load_finance_profile
      @profile = Profile.find_or_create_by!(user: current_user)
      load_account_balances
      sweep_expired_statement_drafts unless controller_name == "statement_drafts"
    end

    # BalanceSync updates @profile in place and locks only when the stored balance has to change.
    def load_account_balances
      @bank_accounts = current_user.finance_bank_accounts.order(:bank_name, :name, :last4).to_a
      @balance_summary = BalanceSync.call(user: current_user, profile: @profile, accounts: @bank_accounts)
    end

    # Expired drafts are already invisible (StatementDraft.active); deleting them is housekeeping, so it
    # runs at most once per DRAFT_SWEEP_INTERVAL per person and process instead of as a DELETE on every page.
    # The throttle lives in process memory: not the session (a read must never change the cookie, see
    # demo_studio_session_race_test) and not Rails.cache (in Production that is Postgres, a query per page).
    DRAFT_SWEEP_INTERVAL = 10.minutes
    DRAFT_SWEEPS = ActiveSupport::Cache::MemoryStore.new(size: 2.megabytes)

    def sweep_expired_statement_drafts
      return unless DRAFT_SWEEPS.write("drafts-swept:#{current_user.id}", true, expires_in: DRAFT_SWEEP_INTERVAL, unless_exist: true)
      current_user.finance_statement_drafts.where("expires_at < ?", Time.current).delete_all
    end

    # When the user's records or profile last changed; insights generated before this are stale.
    # Memoized per request (two MAX queries); a page that checks several insights pays for them once.
    def finance_data_changed_at
      return @finance_data_changed_at if defined?(@finance_data_changed_at)
      @finance_data_changed_at = [current_user.finance_transactions.maximum(:updated_at), current_user.finance_statements.maximum(:updated_at), @profile.updated_at].compact.max
    end

    def insight_stale?(insight)
      changed_at = finance_data_changed_at
      insight.present? && changed_at.present? && insight.generated_at < changed_at
    end

    def prevent_financial_page_caching
      response.headers["Cache-Control"] = "no-store, private"
    end

    def preserve_flash_for_turbo_reload
      # Leaving the account layout's tracked assets triggers a second, full HTML
      # request. Keep messages until that request displays them in the finance UI.
      flash.keep if request.format.turbo_stream?
    end
  end
end
