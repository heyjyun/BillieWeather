module ClientApi
  module V1
    # The signed-in person's cloud financial data, for the apps' Data page: a summary (with
    # storage size and the database's name), a download into the app's local database,
    # and the actions the person asks for there: upload one statement from a local database
    # (a transfer), rename the cloud database, delete one statement, or delete the whole cloud
    # database (only with the typed confirmation). Every query is scoped to current_user.
    class FinanceController < BaseController
      PAGE_SIZE = 2_000
      MAX_UPLOAD_ROWS = 50_000
      MAX_CATEGORIZE_ITEMS = Finance::AiCategorizer::MAX_ITEMS

      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { request.remote_ip },
        with: -> { render json: {error: "rate_limited"}, status: :too_many_requests }

      # A fingerprint of everything the apps download. It changes when anything is
      # added, edited, or deleted, so an app only downloads again when needed.
      def show
        statements = transfer_version_stats(Finance::Statement.where(user_id: current_user.id))
        transactions = transfer_version_stats(Finance::Transaction.where(user_id: current_user.id))
        rules = transfer_version_stats(Finance::MerchantRule.where(user_id: current_user.id))
        categories = transfer_version_stats(Finance::Category.for_user(current_user))
        dimensions = [Finance::Merchant, Finance::Project, Finance::Tag].map do |model|
          transfer_version_stats(model.where(user_id: current_user.id))
        end
        tag_rules = transfer_version_stats(current_user.finance_tag_rules)
        # Tag assignments have no timestamps. Include the pairs so moving a transaction to another tag
        # changes the version even if the total number of assignments stays the same.
        assignments = Finance::TransactionTag.where(user_id: current_user.id)
          .pick(Arel.sql("COUNT(*)"), Arel.sql("COALESCE(SUM(hashtextextended(transaction_id::text || ':' || tag_id::text, 0)::numeric), 0)::text"))
        parts = [statements, transactions, rules, categories, *dimensions, tag_rules, assignments, profile&.currency, profile&.updated_at&.utc&.iso8601(6)]
        render json: {
          currency: profile&.currency,
          name: current_user.cloud_database_name,
          version: Digest::SHA256.hexdigest((parts + ["fx-evidence-v1", "multi-currency-v1", "settlement-allocations-v1", current_user.finance_knowledge_version, Finance::LearningScope.where(scope_key: "global").pick(:knowledge_version).to_i]).to_json),
          statement_count: statements.first, statement_page_size: PAGE_SIZE, transaction_count: transactions.first, rule_count: rules.first,
          bank_account_count: overview.bank_account_count,
          pending_import_count: overview.pending_import_count,
          insight_count: overview.insight_count,
          last_updated_at: [statements, transactions, rules].filter_map { |stats| stats[1] }.max,
          period_start: overview.period_start&.iso8601,
          period_end: overview.period_end&.iso8601,
          storage_bytes: overview.storage_bytes,
          # The statement upload versions this server accepts (docs/architecture/financial-transfer-contract.md §2).
          transfer_contract: Finance::TransferContract.descriptor
        }
      end

      def rename
        if current_user.update(cloud_database_name: params[:name])
          render json: {name: current_user.cloud_database_name}
        else
          render json: {error: "invalid_name"}, status: :unprocessable_entity
        end
      end

      # Deletes the whole cloud database (statements, transactions, rules, bank accounts,
      # analyses, balances), keeping the login and the database's name. The caller must send
      # confirm=delete, which the apps only do after the person typed the confirmation.
      def destroy_all
        return render json: {error: "confirmation_required"}, status: :unprocessable_entity unless params[:confirm] == "delete"
        # A bearer token alone must not be able to erase everything (RecentAuthentication): the app sends the
        # password the person just typed, or a fresh single-use Google assertion for this account.
        reauthentication = RecentAuthentication::Check.new(current_user, purpose: "financial_data_deletion",
          password: params[:current_password], google_assertion: params[:google_assertion])
        passed = reauthentication.pass?
        RecentAuthentication.audit(reauthentication, request: request, user: current_user)
        unless passed
          methods = [("password" if reauthentication.password_offered?), ("google" if reauthentication.google_offered?)].compact
          error = (reauthentication.error == :required) ? "reauthentication_required" : reauthentication.error.to_s
          return render json: {error: error, methods: methods}, status: :forbidden
        end
        counts = Finance::DataDeletion.call(user: current_user)
        render json: {deleted: counts}
      end

      # Adds ONE statement (with its transactions) that the person chose to send from a local
      # database. The same file (SHA-256) is never stored twice, and the cloud keeps one currency.
      # `contract_version` (docs/architecture/financial-transfer-contract.md): absent means 1, the upload of apps
      # from before the contract, handled exactly as before. Version 2 rows also carry their lifecycle, currency,
      # settlements and relationships (Finance::TransferContract); a statement with a row this server cannot store
      # as stated is refused as a whole (422) and nothing of it is written.
      def create_statement
        payload = params.require(:statement)
        # Every value comes from a device: check shapes before use, so bad input is a 422 and never a 500.
        return render json: {error: "invalid"}, status: :unprocessable_entity unless payload.is_a?(ActionController::Parameters)
        version = Finance::TransferContract.version!(payload)
        sha256 = payload[:sha256]
        return render json: {error: "invalid_sha256"}, status: :unprocessable_entity unless sha256.is_a?(String) && sha256.match?(SHA256_FORMAT)
        return render json: {error: "invalid"}, status: :unprocessable_entity unless payload[:transactions].is_a?(Array)
        return render json: {error: "invalid"}, status: :unprocessable_entity unless payload[:currency].is_a?(String) && payload[:filename].is_a?(String)
        rows = payload[:transactions]
        return render json: {error: "empty"}, status: :unprocessable_entity if rows.empty? || rows.length > MAX_UPLOAD_ROWS
        currency = payload[:currency].upcase
        parsed = rows.map { |row| parse_row(row) }
        return render json: {error: "invalid"}, status: :unprocessable_entity if parsed.any?(&:nil?)
        closing = upload_closing_balance(payload)
        return render json: {error: "invalid"}, status: :unprocessable_entity if closing == :invalid
        account = payload[:account].presence && upload_account_details(payload[:account])
        return render json: {error: "invalid"}, status: :unprocessable_entity if account == :invalid
        upload_categories = parse_upload_categories(payload.key?(:categories) ? payload[:categories] : params[:categories])
        return render json: {error: "invalid"}, status: :unprocessable_entity if upload_categories == :invalid
        contract = nil
        if version == 2
          contract = Finance::TransferContract.upload(user: current_user, payload: payload, raw_rows: rows, parsed: parsed, currency: currency)
          # Checked before anything is written; a settled row needs the account its settlement posts to.
          refused = contract.refusals(account.present? && account[:institution].present? && UPLOAD_ACCOUNT_KINDS.key?(account[:kind]))
          return render json: {error: "unrepresentable", rows: refused, contract_version: 2}, status: :unprocessable_entity if refused.any?
        end
        duplicates = nil
        result = current_user.with_lock do
          record = Finance::Profile.find_or_create_by!(user_id: current_user.id) { |p| p.currency = currency }
          next {error: "currency_mismatch", currency: record.currency, status: :conflict} if record.currency != currency
          if (existing = Finance::Statement.find_by(user_id: current_user.id, sha256: sha256))
            next {id: existing.id, created: false, status: :ok, **((version == 2) ? {contract_version: 2} : {})}
          end
          # The app may describe its categories (parents first): missing ones are created under their
          # parent. Names still unknown after that arrive as roots, as before.
          upload_categories.each { |item| ensure_upload_category(item) }
          known = {}
          parsed.each { |row| row[:category] = (known[row[:category]] ||= Finance::Category.ensure_for!(current_user, row[:category])) }
          # Same classification and cross-file duplicate check as a website import; the device's
          # categories are kept (they were decided there).
          # The account the device identified (bank, last four digits, kind) files the statement under
          # the same account as the website's own imports of it: duplicates are compared per account.
          bank_account = upload_account(account)
          plan = Finance::ImportPlan.new(user: current_user, rows: contract ? contract.plan_rows : parsed, bank_account: bank_account, origin: "upload", category_source: "file")
          if plan.empty?
            duplicates = {error: "all_duplicates", skipped: plan.skipped, status: :conflict}
            # Version 2 may have created merchants or projects for the rows: an upload that adds nothing keeps none.
            raise ActiveRecord::Rollback if contract
            next duplicates
          end
          statement = Finance::Statement.create!(user: current_user, filename: payload[:filename].to_s.first(255), currency: currency,
            bank_account: bank_account, sha256: sha256, transaction_count: plan.rows.length, closing_balance: closing,
            closing_balance_on: closing && parse_date(payload[:closing_balance_on]), balance_observed_on: parsed.map { |r| r[:booked_on] }.max)
          stored = {id: statement.id, created: true, skipped_duplicates: plan.skipped, flagged_duplicates: plan.flagged.length, status: :created}
          if contract
            # Raises TransferContract::Refused when the recorder cannot record a settlement as stated: the whole
            # transaction (account, categories, statement, rows, dimensions) is rolled back.
            stored.merge(contract.store!(plan, statement, bank_account), contract_version: 2)
          else
            plan.insert!(statement)
            stored
          end
        end
        result ||= duplicates
        status = result.delete(:status)
        Finance::BalanceSync.call(user: current_user) if result[:created]
        render json: result, status: status
      rescue Finance::TransferContract::UnsupportedVersion
        render json: {error: "unsupported_contract_version", supported: Finance::TransferContract::SUPPORTED}, status: :unprocessable_entity
      rescue Finance::TransferContract::Refused => error
        render json: {error: error.code, rows: error.rows, contract_version: 2}, status: :unprocessable_entity
      rescue ActionController::ParameterMissing, ActiveRecord::RecordInvalid, Finance::TransferContract::Malformed
        render json: {error: "invalid"}, status: :unprocessable_entity
      end

      UPLOAD_ACCOUNT_KINDS = {"checking" => "cash", "savings" => "cash", "credit_card" => "credit", "loan" => "credit"}.freeze
      # Lower-case hex, exactly 64 characters: the same rule as Finance::Statement and the database CHECK.
      SHA256_FORMAT = /\A[0-9a-f]{64}\z/

      # The closing balance a device reported: nil when absent, :invalid when it is not an exact amount
      # (at most 2 decimals, within the column's range) or when its date is not an ISO date.
      private def upload_closing_balance(payload)
        raw = payload[:closing_balance]
        return nil if raw.blank?
        return :invalid unless raw.is_a?(String) || raw.is_a?(Numeric)
        amount = BigDecimal(raw.to_s, exception: false)
        return :invalid if amount.nil? || !amount.finite? || amount != amount.round(2) || amount.abs >= 10**13
        return :invalid if payload[:closing_balance_on].present? && parse_date(payload[:closing_balance_on]).nil?
        amount
      end

      # {institution:, last4:, kind:} from a device, or :invalid. Only four digits are accepted: a
      # full account number is refused rather than stored or silently shortened.
      private def upload_account_details(value)
        return :invalid unless value.respond_to?(:to_unsafe_h)
        details = value.to_unsafe_h.slice("institution", "last4", "kind")
        institution = details["institution"]
        return :invalid unless details["last4"].is_a?(String) && details["last4"].match?(/\A\d{4}\z/)
        institution_ok = institution.nil? || (institution.is_a?(String) && institution.length <= 100 && !institution.match?(/[\x00-\x1f]/))
        return :invalid unless institution_ok
        kind_ok = details["kind"].is_a?(String) && (UPLOAD_ACCOUNT_KINDS.key?(details["kind"]) || details["kind"] == "unknown")
        return :invalid unless kind_ok
        details.symbolize_keys
      end

      # The website account for a device's account identity, or nil when the identity is not
      # complete enough to name exactly one account (no bank or an unknown kind).
      private def upload_account(details)
        return nil unless details && details[:institution].present? && UPLOAD_ACCOUNT_KINDS.key?(details[:kind])
        identity = Finance::StatementAccountIdentity.from_details(bank_name: details[:institution], account_last4: details[:last4],
          account_kind: UPLOAD_ACCOUNT_KINDS.fetch(details[:kind]), account_name: details[:kind].tr("_", " "))
        account = Finance::BankAccount.resolve(user: current_user, identity: identity)
        account.update!(account_type: details[:kind]) if account&.previously_new_record?
        account
      end

      # Deletes ONE statement (and its transactions) from the cloud, the same way the
      # website's statement list does. There is deliberately no "delete everything" here:
      # that stays on the website, behind its own confirmation.
      def destroy_statement
        statement = Finance::Statement.where(user_id: current_user.id).find(params[:id])
        statement.destroy!
        Finance::BalanceSync.call(user: current_user)
        Finance::Profile.where(user_id: current_user.id).touch_all
        render json: {deleted: {id: statement.id, transactions: statement.transaction_count}}
      rescue ActiveRecord::RecordNotFound
        render json: {error: "not_found"}, status: :not_found
      end

      def statements
        # Older clients download the original payload. New clients request bounded pages.
        after_id = params[:after_id].to_i if params.key?(:after_id)
        limit = params[:limit].present? ? params[:limit].to_i.clamp(1, PAGE_SIZE) : PAGE_SIZE
        items = overview.statements(order: :id, after_id: after_id, limit: limit + 1)
        more = after_id && items.length > limit
        items.pop if more
        rows = items.map do |item|
          statement = item.statement
          {id: statement.id, filename: statement.filename, currency: statement.currency, sha256: statement.sha256,
           transaction_count: statement.transaction_count, closing_balance: decimal(statement.closing_balance),
           closing_balance_on: statement.closing_balance_on&.iso8601, imported_at: statement.created_at.utc.iso8601,
           period_start: item.period_start&.iso8601, period_end: item.period_end&.iso8601}
        end
        payload = {statements: rows}
        payload[:next_after_id] = more ? rows.last.fetch(:id) : nil if after_id
        render json: payload
      end

      # Pages ordered by id: pass the last id you received as after_id.
      def transactions
        after_id = params[:after_id].to_i
        limit = params[:limit].to_i.clamp(1, PAGE_SIZE)
        limit = PAGE_SIZE if params[:limit].blank?
        # Statement rows used as a web entry's bank settlement (settled_into) are still sent: devices do not receive
        # web manual entries, so the bank row remains their record of that purchase.
        page = Finance::Transaction.where(user_id: current_user.id, deleted_at: nil, superseded_by_id: nil).where.not(statement_id: nil).where("id > ?", after_id).order(:id).limit(limit)
          .preload(:statement, :bank_account, :merchant, :project, :tags).to_a
        allocations = Finance::Amounts::Facts.allocations_for(page.map(&:id))
        @settlement_parts = Finance::SettlementAllocation.where(user_id: current_user.id, settlement_id: allocations.values.flatten.map(&:settlement_id).uniq)
          .group(:settlement_id).count
        # Relationships by row identifier (financial-transfer-contract.md §3–4), all within this person's book.
        links = Finance::TransactionLink.where(user_id: current_user.id, from_transaction_id: page.map(&:id), link_type: Finance::TransferContract::LINK_TYPES)
          .order(:id).group_by(&:from_transaction_id)
        referenced = page.flat_map { |t| [t.settled_into_id, t.reverses_transaction_id] } +
          allocations.values.flatten.map { |a| a.settlement.source_transaction_id } + links.values.flatten.map(&:to_transaction_id)
        @uuids = Finance::Transaction.where(user_id: current_user.id, id: referenced.compact.uniq).pluck(:id, :uuid).to_h
        render json: {
          transactions: page.map do |transaction|
            {id: transaction.id, uuid: transaction.uuid, statement_id: transaction.statement_id, booked_on: transaction.booked_on.iso8601,
             description: transaction.description, original_description: transaction.original_description, amount: decimal(transaction.amount),
             source_currency: transaction.denominated_currency, settlement_fx: transaction.settlement_fx.presence, confirmed_fx: transaction.confirmed_fx.presence,
             category: transaction.category, kind: transaction.kind, tax_review: transaction.tax_review, excluded: transaction.excluded,
             # The classification dimensions (Finance::Merchant/Project/Tag) by their own stable id, so a
             # device can match them to the merchants/projects/tags list below without re-minting ids.
             merchant_id: transaction.merchant_id, project_id: transaction.project_id, tag_ids: transaction.tags.map(&:id),
             note: transaction.note, category_source: transaction.category_source,
             **lifecycle_payload(transaction, allocations.fetch(transaction.id, [])),
             settled_into_uuid: @uuids[transaction.settled_into_id], reverses_uuid: @uuids[transaction.reverses_transaction_id],
             links: links.fetch(transaction.id, []).map do |link|
               {type: link.link_type, to_uuid: @uuids[link.to_transaction_id], amount: decimal(link.amount), status: link.status, decided_by: link.decided_by}
             end}
          end,
          next_after_id: (page.length == limit) ? page.last.id : nil
        }
      end

      def rules
        render json: {knowledge: Finance::Knowledge.snapshot(current_user, since: Integer(params[:knowledge_version].to_s, exception: false), digest: params[:knowledge_digest]), rules: Finance::MerchantRule.where(user_id: current_user.id).order(:merchant_key, :income)
          .map { |rule| {merchant_key: rule.merchant_key, income: rule.income, category: rule.category} }}
      end

      # The person's categories (docs/architecture/category-hierarchy.md, Sync). `categories` keeps its
      # old meaning for older apps: every name except the ten legacy built-in names. `tree` lists every
      # category, parents before children (never `expanded`: that preference stays per database).
      #
      # Also carries the other classification dimensions (merchants, projects, tags — same model as
      # Finance::DimensionsController, the website's own admin for them): every one of the person's rows,
      # by its own stable Finance::Merchant/Project/Tag id, archived ones included (an app decides for
      # itself whether to hide them). There is no dedicated route for these (config/routes.rb is held by
      # another session while this was written); piggy-backing on `/categories` keeps this a single
      # "classification dimensions" download instead of a second wire format. See `#transactions`, whose
      # rows carry `merchant_id`/`project_id`/`tag_ids` referencing these same ids.
      def categories
        tree = Finance::CategoryTree.new(current_user)
        legacy = Finance::DefaultCategories::LEGACY_NAMES
        render json: {
          categories: tree.nodes.map(&:name).reject { |name| legacy.include?(name) }.sort_by { |name| [name.downcase, name] },
          tree: tree.as_wire,
          merchants: dimension_wire(Finance::Merchant),
          projects: dimension_wire(Finance::Project),
          tags: dimension_wire(Finance::Tag), tag_rule_book: Finance::TagRuleBook.read(current_user)
        }
      end

      # "Categorize with AI" from an app. The app sends only what its consent screen shows: for
      # each merchant a key, a cleaned description and the direction, plus its categories as names or
      # full paths ("Food & dining › Groceries"). Nothing is stored here; the answer maps keys to
      # category names and may propose new subcategories (`proposals`, ignored by older apps).
      def categorize
        return render json: {error: "consent_required"}, status: :unprocessable_entity unless params[:consent] == true
        return render json: {error: "not_configured"}, status: :service_unavailable unless Finance::AiCategorizer.available?(current_user)
        items = Array(params[:items])
        custom = Array(params[:categories])
        if items.empty? || items.length > MAX_CATEGORIZE_ITEMS || custom.length > Finance::Category::MAX_PER_USER ||
            !custom.all? { |name| valid_category_reference?(name) }
          return render json: {error: "invalid"}, status: :unprocessable_entity
        end
        cleaned = items.map do |item|
          next nil unless item.respond_to?(:[]) && item[:key].is_a?(String) && item[:key].match?(/\A[\w-]{1,20}\z/) && %w[in out].include?(item[:direction])
          text = Finance::AiCategorizer.clean_text(item[:description].to_s.first(200))
          text && {key: item[:key], text: text, direction: item[:direction]}
        end
        return render json: {error: "invalid"}, status: :unprocessable_entity if cleaned.any?(&:nil?) || cleaned.map { |item| item[:key] }.uniq.length != cleaned.length
        Finance::AiCategorizer.claim_run!(current_user)
        result = Finance::AiCategorizer.suggest_with_proposals(items: cleaned, categories: custom, legacy: true, user: current_user)
        render json: {
          assignments: result[:assignments].map { |key, category| {key: key, category: category} },
          proposals: result[:proposals].map { |proposal| proposal.slice(:parent, :name, :keys) }
        }
      rescue Finance::AiCategorizer::Error => error
        status = {wait: :too_many_requests, not_configured: :service_unavailable, quota: :service_unavailable}.fetch(error.code, :bad_gateway)
        render json: {error: error.code.to_s}, status: status
      end

      private

      # Include every row's timestamp so an edit from a slower clock changes the version even when
      # the newest timestamp stays the same. Read the count, latest timestamp and hash in one scan.
      def transfer_version_stats(scope)
        table = scope.klass.quoted_table_name
        count, latest, revision = scope.pick(Arel.sql("COUNT(*)"), Arel.sql("MAX(#{table}.updated_at)"),
          Arel.sql("COALESCE(SUM(hashtextextended(#{table}.id::text || ':' || #{table}.updated_at::text, 0)::numeric), 0)::text"))
        [count, latest&.utc&.iso8601(6), revision]
      end

      def profile
        @profile ||= Finance::Profile.find_by(user_id: current_user.id)
      end

      def overview
        @overview ||= Finance::DatabaseOverview.new(current_user)
      end

      def parse_date(value)
        Date.iso8601(value.to_s)
      rescue Date::Error
        nil
      end

      # One uploaded transaction, validated like an imported one; nil if anything is off.
      def parse_row(row)
        return nil unless row.respond_to?(:key?) && row.respond_to?(:[])
        amount = BigDecimal(row[:amount].to_s, exception: false)
        booked_on = parse_date(row[:booked_on])
        description = row[:description].to_s
        return nil if amount.nil? || !amount.finite? || amount != amount.round(2) || amount.abs >= 10**13
        return nil if booked_on.nil? || description.blank? || description.length > 500
        original_description = row.key?(:original_description) ? row[:original_description] : description
        return nil unless original_description.is_a?(String) && original_description.present? && original_description.length <= 500
        kind = row[:kind]
        return nil if row.key?(:kind) && !Finance::Domain::TRANSACTION_KINDS.include?(kind)
        category = Finance::Category.normalize_name(row[:category])
        return nil if category.empty? || category.length > Finance::Category::MAX_LENGTH
        {booked_on: booked_on, description: description, original_description: original_description, kind: kind, amount: amount, category: category,
         tax_review: row[:tax_review] == true, excluded: row[:excluded] == true}
      end

      # A category name, or a path of names joined by " › ", each part already normalized.
      def valid_category_reference?(value)
        return false unless value.is_a?(String) && value.present? && value.length <= 400
        parts = value.split(Finance::Category::PATH_SEPARATOR.strip).map(&:strip)
        parts.any? && parts.all? { |part| part.present? && part.length <= Finance::Category::MAX_LENGTH && part == Finance::Category.normalize_name(part) } &&
          (parts.length > 1 || value == Finance::Category.normalize_name(value))
      end

      # [{name:, parent:, kind:}] from a statement upload (parents first), [] when absent, :invalid when malformed.
      def parse_upload_categories(value)
        return [] if value.nil?
        return :invalid unless value.is_a?(Array) && value.length <= Finance::Category::MAX_PER_USER
        value.map do |item|
          return :invalid unless item.respond_to?(:key?) && item.respond_to?(:[])
          name = item[:name]
          parent = item[:parent]
          kind = item[:kind]
          shape_ok = name.is_a?(String) && (parent.nil? || parent.is_a?(String)) && (kind.nil? || Finance::Category::KINDS.include?(kind))
          return :invalid unless shape_ok
          name = Finance::Category.normalize_name(name)
          parent &&= Finance::Category.normalize_name(parent).presence
          return :invalid if name.empty? || name.length > Finance::Category::MAX_LENGTH || (parent && parent.length > Finance::Category::MAX_LENGTH)
          {name: name, parent: parent, kind: kind}
        end
      end

      # Creates one category an app described, unless the cloud already has that name. A root of kind
      # transfer goes under the Transfers category (people cannot create transfer roots).
      def ensure_upload_category(item)
        return if item[:name].casecmp?(Finance::Category::UNCATEGORIZED) || Finance::Category.lookup(current_user, item[:name])
        parent = item[:parent]
        parent = Finance::Category.name_for_key(current_user, Finance::DefaultCategories::TRANSFERS_KEY) if parent.nil? && item[:kind] == "transfer"
        parent = nil if parent == Finance::Category::UNCATEGORIZED || (parent && Finance::Category.lookup(current_user, parent).nil?)
        Finance::Category.ensure_for!(current_user, item[:name], parent: parent, kind: item[:kind])
      end

      # Multi-currency lifecycle (docs/architecture/multi-currency-ledger.md §3–4): decimals as exact strings, and the
      # Resolver's summary of the confirmed settlements (the rate is the bank's or derived from them, never a market rate).
      def lifecycle_payload(transaction, allocations)
        resolution = begin
          Finance::Amounts::Facts.resolve(transaction, allocations: allocations)
        rescue ArgumentError
          nil
        end
        {original_amount: decimal(transaction.original_amount), original_currency: transaction.original_currency,
         bank_posting_status: transaction.bank_posting_status, settlement_status: transaction.settlement_status,
         reconciliation_status: transaction.reconciliation_status, settled_amount: decimal(transaction.settled_amount),
         settled_currency: transaction.settled_currency, settled_on: transaction.settled_on&.iso8601,
         settled_into_id: transaction.settled_into_id,
         settlement_allocations: allocations.map do |a|
           # fee, reference, evidence row and settlement identity travel too (financial-transfer-contract.md §3).
           Finance::Amounts::Facts.allocation(a).merge(fee_amount: a.settlement.fee_amount, bank_reference: a.settlement.bank_reference,
             source_id: @uuids.key?(a.settlement.source_transaction_id) ? a.settlement.source_transaction_id : nil,
             source_uuid: @uuids[a.settlement.source_transaction_id], settlement_uuid: a.settlement.uuid,
             settlement_parts: @settlement_parts.fetch(a.settlement_id))
             .transform_values { |v| v.is_a?(BigDecimal) ? v.to_s("F") : v }
         end,
         settlement: resolution && {confirmed: resolution[:confirmed], estimated: resolution[:estimated],
                                    estimate_incomplete: resolution[:estimate_incomplete], effective_rate: resolution[:effective_rate],
                                    allocation_count: allocations.size}}
      end

      # Every one of the person's merchants/projects/tags, by their own id (see `#categories`).
      def dimension_wire(model)
        model.where(user_id: current_user.id).order(:id).map do |row|
          {id: row.id, name: row.name, note: row.note, archived: row.archived?, updated_at: row.updated_at.utc.iso8601(6)}
        end
      end

      # Exact decimal as text ("-12.50"), never a float.
      def decimal(value)
        value&.to_d&.to_s("F")&.then { |text| text.include?(".") ? text : "#{text}.0" }
      end
    end
  end
end
