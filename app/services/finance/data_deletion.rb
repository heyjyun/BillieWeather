module Finance
  # "Delete my financial data": removes every finance record that belongs to one person and
  # keeps their login. BillieWeather does not store uploaded statement files (they are parsed
  # in memory and only the extracted rows are saved). Receipt files and fixed-asset documents ARE kept
  # (private database storage, Finance::Receipt#file, Finance::FixedAsset#documents) and are purged here first. No background jobs hold finance
  # data, so the database rows below, the receipt files and the cached forecast are everything there is.
  #
  # What is deleted and what is kept, table by table, is declared in config/data_lifecycle.yml
  # (docs/architecture/data-lifecycle.md). test/models/data_lifecycle_manifest_test.rb fails when a table is
  # missing there, and test/services/data_lifecycle_deletion_test.rb fails when this class and that file disagree.
  #
  # Deletion runs under the same per-user row lock that statement imports and balance
  # syncing take, inside one database transaction: it either removes everything or nothing.
  class DataDeletion
    # Order matters: children before the rows their foreign keys point at.
    # TagRuleSuppression (-> TagRule, Transaction) before Transaction; TagRule (-> Tag, BankAccount,
    # Project) before all three of those, same "children before the rows their foreign keys point at"
    # rule the comment above describes (db/migrate/20261203150000's FKs are ON DELETE CASCADE too, so
    # this ordering is defense-in-depth, not the only thing keeping it correct).
    MODELS = [::Tax::WorkspaceRevision, ::Tax::WorkspaceRecord, ::BillieCommand::Turn, KnowledgeRevision, CommandExecution, AuditEvent, FixedAssetTransaction, FixedAssetCashFlow, FixedAssetLiability, FixedAssetValuation, FixedAsset, FixedAssetCategory, FixedAssetPreference, FinancingScenario, LoanTerms, ReceivablePayment, ReceivableInvoice, ReceivableCustomer, OrganizeRun, CaptureToken, ReceiptMatch, Receipt, TransactionLink,
      JournalLine, JournalEntry, SettlementAllocation, Settlement, TagRuleSuppression, Transaction, CreditFacilityInstrument, PaymentInstrument, AccountDisplayPreference, AccountCurrencyLedger, LedgerAccount, BudgetTemplate, Budget, RecurringRule, TagRule, Merchant, Project, Tag, CategorySetting,
      CreditFacilityProfile, StatementDraft, Statement, AccountTag, CryptoHolding, BankAccount, UserInstitution, AccountCategory, MerchantRule, CustomCategory, CategoryProposal, Category, Insight, AssistantMessage, Book, Profile].freeze

    # Records derived from, or pointing at, the financial records above. They are removed first.
    # - Forecast snapshots (with their assumptions, feedback and outcomes, ON DELETE CASCADE): balances and
    #   projections. An assumption matched to an entry would otherwise stop the whole deletion: its foreign key
    #   to the entry clears `user_id`, which is NOT NULL.
    # - Reports 2.0: exports and snapshots (the computed figures) before the definitions they point at; signals.
    # - Connect: the accounts and balances a provider reported, the consent log and the connection (its tokens).
    # - Billie Command: the typed command (kept up to 30 days otherwise), its plans and results (ON DELETE
    #   CASCADE), the person's own learned samples, and aliases that name accounts and categories being deleted.
    RELATED_MODELS = [ForecastSnapshot, ReportExport, ReportSnapshot, ReportDefinition, ReportSignal,
      ConnectedAccount, ConnectionEvent, InstitutionConnection,
      ::BillieCommand::CommandRequest, ::BillieCommand::Sample, ::BillieCommand::Preference].freeze

    # Removed by a statement of their own in delete_records! (not through MODELS or RELATED_MODELS).
    EXPLICIT_TABLES = %w[finance_learning_queues finance_change_log finance_account_period_facts finance_flow_period_facts
      finance_flow_valued_facts finance_flow_valued_periods finance_materialization_events finance_materialization_states].freeze

    # Short-lived cache entries that hold a person's figures, by key prefix (the user id follows).
    USER_CACHE_KEYS = ["finance:insight_suggestion:"].freeze

    def self.call(user:)
      new(user: user).call
    end

    def initialize(user:)
      raise ArgumentError, "a saved user is required" unless user&.persisted?
      @user = user
    end

    # Returns {table_name => rows deleted}.
    def call
      counts = User.find(@user.id).with_lock { delete_records! }
      self.class.clear_cached_forecasts(@user.id)
      counts
    end

    # For callers that already hold the user's lock inside their own transaction.
    def delete_records!
      ActiveStorage::Attachment.where(record_type: Receipt.name, record_id: Receipt.where(user_id: @user.id).select(:id)).includes(:blob).find_each(&:purge)
      ActiveStorage::Attachment.where(record_type: FixedAsset.name, record_id: FixedAsset.where(user_id: @user.id).select(:id)).includes(:blob).find_each(&:purge)
      Ai::Preference.where(user_id: @user.id).update_all(review_cadence: nil, last_review: nil)
      Ai::UsageEvent.where(user_id: @user.id, provider: "baie", route: "local").delete_all
      LearningQueue.where(user_id: @user.id).delete_all
      # Rows retired into another entry point at it; clear the self-references before the rows go.
      Transaction.where(user_id: @user.id).where.not(settled_into_id: nil).update_all(settled_into_id: nil)
      Transaction.where(user_id: @user.id).where.not(reverses_transaction_id: nil).update_all(reverses_transaction_id: nil)
      related = RELATED_MODELS.to_h { |model| [model.table_name, model.where(user_id: @user.id).delete_all] }
      counts = related.merge(MODELS.to_h { |model| [model.table_name, model.where(user_id: @user.id).delete_all] })
      # Starting over: the next read creates the default categories again (Finance::Category.ensure_seeded!).
      User.where(id: @user.id).update_all("finance_categories_seeded_at = NULL, finance_knowledge_version = finance_knowledge_version + 1")
      Category.remember_seeded(@user, nil)
      # Derived facts and the change log of the rows deleted above (the deletes themselves were just logged).
      Materialization.forget(@user.id)
      counts
    end

    # Prophet forecasts are cached for up to 12 hours under keys that start with the user's id.
    # Takes an id so it also works after the user record itself is gone.
    # Redis and the shared PostgreSQL store match a glob; the in-process stores turn a String into a Regexp, so
    # they get an anchored one.
    # v1 entries written before the v2 key change can still be alive (12-hour expiry).
    FORECAST_CACHE_NAMESPACES = ["finance/prophet/v1", CashFlowForecast::PROPHET_CACHE_NAMESPACE].freeze

    def self.clear_cached_forecasts(user_id, cache: Rails.cache)
      USER_CACHE_KEYS.each { |prefix| cache.delete("#{prefix}#{Integer(user_id)}") }
      glob = cache.is_a?(ActiveSupport::Cache::RedisCacheStore) || cache.is_a?(BilliePostgresCacheStore)
      FORECAST_CACHE_NAMESPACES.each do |namespace|
        prefix = "#{namespace}/#{Integer(user_id)}/"
        cache.delete_matched(glob ? "#{prefix}*" : /\A#{Regexp.escape(prefix)}/)
      end
      nil
    rescue NotImplementedError
      # A store that cannot match keys: entries still expire within 12 hours and are keyed by the
      # deleted data's timestamps, so they can no longer be read for this person.
      nil
    rescue => error
      # The records are already gone; a cache outage must not turn that into an error page.
      Rails.logger.warn("Forecast cache could not be cleared for user #{user_id}: #{error.class}")
      nil
    end
  end
end
