module BillieCommand
  module Evals
    # Independent held-out entity-resolution measurement (Phase 16/20). The cases, books and request
    # sidecar under ROOT were authored separately from the resolver and the candidate corpora, and
    # every case is labelled with what a careful person expects. The runner reuses the candidate
    # runners' resolver invocation (EntityRunner.directory, DomainEntityRunner::Lookup,
    # TransactionEntityRunner and BudgetEntityRunner preview observation, the TagEntityRunner and
    # ReceivableEntityRunner call shapes) without changing them, and never prepares a financial
    # write: database-backed books exist only inside a transaction that is always rolled back, and
    # observation runs while writes are prevented. Database-backed kinds therefore run only in the
    # test environment; elsewhere they are counted as unevaluated, never guessed.
    #
    # The returned failure ids identify sealed cases for the program principal. Callers that publish
    # results (AcceptanceReport) must use the aggregate counts only. No case text or label leaves here.
    module HeldoutEntityRunner
      ROOT = Rails.root.join("test/fixtures/files/billie_command/heldout_entities/v1")
      VERSION = "billie-heldout-entity-eval/1".freeze
      ACCOUNT_KINDS = %w[account institution credit_card loan investment_account currency last4].freeze
      MEMORY_KINDS = (ACCOUNT_KINDS + ["category"]).freeze
      DATABASE_KINDS = %w[fixed_asset recurring_rule merchant budget tag receivable_invoice].freeze
      # Gate classes: "unambiguous" cases expect one clear referent (the 99% gate), "ambiguous" cases
      # expect a clarification with the candidate set, "negative" cases expect no referent.
      CLASSES = {"unambiguous" => %w[found], "ambiguous" => %w[clarify], "negative" => %w[missing incompatible abstain]}.freeze
      PURPOSES = %w[any spending income transfer_from transfer_to].freeze
      TODAY = Date.new(2026, 12, 1)
      Observed = Data.define(:status, :ref, :candidates)
      Book = Data.define(:user, :context, :refs, :tools)

      module_function

      def load(root: ROOT)
        rows = root.join("heldout.jsonl").each_line.map { |line| JSON.parse(line) }
        cases = EntityCorpus.validate!(rows, expected_split: "heldout")
        requests = JSON.parse(root.join("requests.json").read)
        raise ArgumentError, "held-out request inventory mismatch" unless requests.keys.sort == cases.map(&:id).sort
        cases.each do |entry|
          request = requests.fetch(entry.id)
          raise ArgumentError, "unsupported held-out stage" unless entry.stage == "record_resolution"
          raise ArgumentError, "unsupported held-out kind" unless (MEMORY_KINDS + DATABASE_KINDS).include?(entry.entity_kind)
          raise ArgumentError, "held-out class disagrees with its expected status" unless CLASSES.fetch(request.fetch("class")).include?(entry.expect.status)
          raise ArgumentError, "unsupported held-out purpose" unless PURPOSES.include?(request.fetch("purpose", "any"))
        end
        [cases, JSON.parse(root.join("books.json").read), requests]
      end

      def run(root: ROOT, database: Rails.env.test?)
        cases, books, requests = load(root: root)
        observed = observe_memory(cases.select { |entry| MEMORY_KINDS.include?(entry.entity_kind) }, books, requests)
        db_cases = cases.select { |entry| DATABASE_KINDS.include?(entry.entity_kind) }
        observed.merge!(observe_database(db_cases, books, requests)) if database && db_cases.any?
        summarize(cases, requests, observed)
      end

      # ---------------------------------------------------------------- grading

      def correct?(expect, actual)
        case expect.status
        when "found" then actual.status == "found" && actual.ref == expect.ref
        when "clarify" then actual.status == "clarify" && actual.candidates.sort == expect.candidates.sort
        # Abstention asks for a referent without choosing one; a resolver that reports nothing found
        # (and offers the directory) behaves the same way, so either counts.
        when "abstain" then %w[abstain missing].include?(actual.status)
        else actual.status == expect.status
        end
      end

      # A commit to a single record the person did not mean (or did not unambiguously mean).
      def wrong_commit?(expect, actual)
        actual.status == "found" && !(expect.status == "found" && actual.ref == expect.ref)
      end

      def failure_category(expect, actual)
        return "#{expect.status}->wrong_ref" if expect.status == "found" && actual.status == "found"
        return "clarify->wrong_candidates" if expect.status == "clarify" && actual.status == "clarify"
        "#{expect.status}->#{actual.status}"
      end

      def summarize(cases, requests, observed)
        evaluated = cases.select { |entry| observed.key?(entry.id) }
        graded = evaluated.map do |entry|
          actual = observed.fetch(entry.id)
          {entry: entry, klass: requests.fetch(entry.id).fetch("class"), actual: actual,
           correct: correct?(entry.expect, actual), wrong_commit: wrong_commit?(entry.expect, actual)}
        end
        by_class = CLASSES.keys.to_h do |klass|
          rows = graded.select { |row| row[:klass] == klass }
          [klass.to_sym, {correct: rows.count { |row| row[:correct] }, evaluated: rows.size,
                          unevaluated: cases.count { |entry| requests.fetch(entry.id).fetch("class") == klass } - rows.size,
                          wrong_commits: rows.count { |row| row[:wrong_commit] }}]
        end
        ambiguous = graded.select { |row| row[:klass] == "ambiguous" }
        by_class[:ambiguous][:clarified] = ambiguous.count { |row| row[:actual].status == "clarify" }
        failed = graded.reject { |row| row[:correct] }
        tally = ->(key) { graded.group_by { |row| row[:entry].public_send(key) }.sort.to_h.transform_values { |rows| {cases: rows.size, correct: rows.count { |row| row[:correct] }} } }
        {version: VERSION, split: "heldout", cases: cases.size, evaluated: graded.size, unevaluated: cases.size - graded.size,
         correct: graded.count { |row| row[:correct] }, wrong_commits: graded.count { |row| row[:wrong_commit] },
         **by_class, by_kind: tally.call(:entity_kind), by_locale: tally.call(:locale),
         failure_categories: failed.map { |row| failure_category(row[:entry].expect, row[:actual]) }.tally.sort.to_h,
         failures: failed.map { |row| row[:entry].id }}
      end

      # ---------------------------------------------------------------- in-memory directories

      def observe_memory(cases, books, requests)
        directories = {}
        cases.to_h do |entry|
          resolver, accounts, categories = directories[entry.book_id] ||= EntityRunner.directory(books.fetch(entry.book_id))
          request = requests.fetch(entry.id)
          actual = if entry.entity_kind == "category"
            result = resolver.category_resolution(entry.text)
            case result.status
            when :found then found(categories.fetch(result.value))
            when :ambiguous then clarify(result.options.map { |option| categories.fetch(option.fetch(:value)) })
            else Observed.new(status: "missing", ref: nil, candidates: [])
            end
          else
            result = resolver.account(entry.text, currency: request["currency"], purpose: request.fetch("purpose", "any").to_sym)
            case result.status
            when :found then found(accounts.fetch(result.value.id.to_s))
            when :ambiguous then clarify(result.options.map { |option| accounts.fetch(option.fetch(:value)) })
            else Observed.new(status: result.status.to_s, ref: nil, candidates: [])
            end
          end
          [entry.id, actual]
        end
      end

      # ---------------------------------------------------------------- database-backed books

      def observe_database(cases, books, requests)
        raise ArgumentError, "synthetic test environment required" unless Rails.env.test?
        observed = {}
        ActiveRecord::Base.transaction(requires_new: true) do
          seeded = cases.map(&:book_id).uniq.index_with { |book_id| seed(books.fetch(book_id)) }
          receivables = seeded.values.flat_map { |book| book.refs.fetch("receivable").to_a }
          raise ArgumentError, "duplicate receivable reference" unless receivables.to_h.size == receivables.size
          receivables = receivables.to_h
          ActiveRecord::Base.while_preventing_writes do
            cases.each do |entry|
              book = seeded.fetch(entry.book_id)
              observed[entry.id] = begin
                observe_record(entry, book, books.fetch(entry.book_id), requests.fetch(entry.id), receivables)
              rescue ArgumentError, KeyError
                Observed.new(status: "error", ref: nil, candidates: [])
              end
            end
          end
          raise ActiveRecord::Rollback
        end
        observed
      end

      def observe_record(entry, book, spec, request, receivables)
        case entry.entity_kind
        when "fixed_asset", "recurring_rule"
          refs = book.refs.fetch(entry.entity_kind).invert
          lookup = DomainEntityRunner::Lookup.new(user: book.user, context: DomainEntityRunner::Context.new(TODAY), resolver: nil, urls: nil)
          record, question = lookup.resolve(entry.entity_kind, entry.text)
          return found(refs.fetch(record.id.to_s)) if record
          if %w[ambiguous recurring_rule_ambiguous].include?(question.fetch(:code))
            clarify(question.fetch(:options).map { |option| refs.fetch(option.fetch(:value)) })
          else
            Observed.new(status: "missing", ref: nil, candidates: [])
          end
        when "merchant"
          params = {"query" => entry.text, "new_note" => "Reviewed"}
          params["date"] = Date.iso8601(request["date"]) if request["date"]
          params["amount"] = BigDecimal(request["amount"]) if request["amount"]
          handler = TransactionEntityRunner::HANDLERS.fetch("update").new(user: book.user, context: book.context,
            resolver: Execution::EntityResolver.new(book.user, book.context), urls: nil)
          preview = handler.prepare(TransactionEntityRunner::Step.new(params))
          outcome(TransactionEntityRunner.send(:preview_result, preview, book.refs.fetch("transaction").invert, "update"))
        when "budget"
          command = Registry.fetch("budget.delete")
          handler = Handlers::BudgetDelete.new(user: book.user, context: book.context,
            resolver: Execution::EntityResolver.new(book.user, book.context), urls: nil)
          step = BudgetEntityRunner::Step.new(command: command, params: request.slice("budget_period").merge("category" => entry.text))
          actual, _question = BudgetEntityRunner.send(:observe, handler, step, book.refs.fetch("budget").invert)
          outcome(actual)
        when "tag" then observe_tag(entry, book, spec)
        when "receivable_invoice"
          invoice_ref, customer_ref = entry.text.split
          args = {"invoice_id" => receivables.fetch(invoice_ref)}
          args["customer_id"] = receivables.fetch(customer_ref) if customer_ref
          data = book.tools.call("billie_receivables_risk", args).fetch(:data)
          data[:matched] ? found(invoice_ref) : Observed.new(status: "missing", ref: nil, candidates: [])
        end
      end

      def observe_tag(entry, book, spec)
        raw = {"intent" => "tag.apply", "parameters" => {"query" => spec.dig("tags", "merchant"), "tag" => entry.text},
               "missing_fields" => [], "ambiguities" => []}
        step = Execution::Validator.new(user: book.user, context: book.context).step(raw)
        return Observed.new(status: "missing", ref: nil, candidates: []) if step.issues.any?
        refs = book.refs.fetch("tag").invert
        result = Handlers::TagApply.new(user: book.user, context: book.context, resolver: Execution::EntityResolver.new(book.user, book.context),
          urls: ->(name, **) { "/#{name}" }).prepare(step)
        if result.clarify?
          question = result.clarifications.sole
          return Observed.new(status: "missing", ref: nil, candidates: []) unless question.fetch(:code).to_s.include?("ambiguous")
          return clarify(question.fetch(:options).map { |option| refs.fetch(option.fetch(:value).to_s) })
        end
        return Observed.new(status: "missing", ref: nil, candidates: []) if result.data.fetch(:create_tag)
        found(refs.fetch(result.data.fetch(:tag_id).to_s))
      end

      # Seeds one synthetic owner with the book's records. Only called inside the rolled-back transaction.
      def seed(spec)
        user = User.create!(email: "heldout-entity-#{SecureRandom.uuid}@example.com", password: SecureRandom.base58(24),
          first_name: "Held", last_name: "Out", nickname: "Billie", usage_region: "US", time_zone: "UTC")
        user.create_default_team
        refs = Hash.new { |hash, key| hash[key] = {} }
        spec.fetch("fixed_asset", {}).each do |ref, attrs|
          asset = Finance::FixedAsset.create!(user: user, name: attrs.fetch("name"), category: "equipment", currency: "USD",
            archived_at: (Time.utc(2026, 11, 1) if attrs["archived"]), disposed_on: (Date.new(2026, 6, 1) if attrs["disposed"]))
          refs["fixed_asset"][ref] = asset.id.to_s
        end
        spec.fetch("recurring_rule", {}).each do |ref, attrs|
          rule = user.finance_recurring_rules.create!(name: attrs.fetch("name"), frequency: "monthly", interval: 1, start_on: TODAY,
            template: {"kind" => "expense", "merchant_name" => attrs.fetch("merchant")})
          refs["recurring_rule"][ref] = rule.id.to_s
        end
        if (rows = spec["transactions"])
          account = user.finance_bank_accounts.create!(manual: true, name: "Held-out spending", account_type: "checking", currency: "USD")
          merchants = {}
          rows.each do |ref, attrs|
            merchant = merchants[attrs.fetch("merchant")] ||= Finance::Merchant.create!(user: user, name: attrs.fetch("merchant"))
            row = user.finance_transactions.create!(bank_account: account, entry_origin: "manual", kind: "expense", amount: attrs.fetch("amount"),
              booked_on: Date.iso8601(attrs.fetch("date")), description: attrs.fetch("description"), merchant: merchant,
              category: Finance::Transaction::UNCATEGORIZED, category_source: "user", deleted_at: (Time.utc(2026, 11, 28) if attrs["deleted"]))
            refs["transaction"][ref] = row.id.to_s
          end
        end
        if (budgets = spec["budgets"])
          budgets.fetch("categories").each do |name|
            Finance::Category.create_for!(user, name: name, kind: "expense")
          rescue ActiveRecord::RecordInvalid
            nil # already present among the defaults
          end
          budgets.fetch("budgets").each do |ref, (category, period)|
            refs["budget"][ref] = user.finance_budgets.create!(category: category, period: period, amount: 100).id.to_s
          end
        end
        if (tags = spec["tags"])
          tags.fetch("tags").each { |ref, name| refs["tag"][ref] = Finance::Tag.create!(user: user, name: name).id.to_s }
          statement = user.finance_statements.create!(filename: "heldout-entity.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1)
          user.finance_transactions.create!(statement: statement, booked_on: Date.new(2026, 11, 15), description: tags.fetch("merchant"),
            amount: "-6.25", category: Finance::Transaction::UNCATEGORIZED)
        end
        if (receivables = spec["receivables"])
          today = user.finance_today
          customers = receivables.fetch("customers").to_h do |ref, name|
            [ref, Finance::ReceivableCustomer.create!(user: user, name: name)]
          end
          customers.each { |ref, customer| refs["receivable"][ref] = customer.id }
          receivables.fetch("invoices").each do |ref, attrs|
            issued = today - attrs.fetch("issued_days_ago")
            invoice = Finance::ReceivableInvoice.create!(user: user, customer: customers.fetch(attrs.fetch("customer")), amount: 100, currency: "USD",
              issued_on: issued, due_on: issued + 7, number: attrs.fetch("number"))
            invoice.record_payment!(amount: 100, received_on: today - 1) if attrs["paid"]
            refs["receivable"][ref] = invoice.id
          end
        end
        %w[fixed_asset recurring_rule transaction budget tag receivable].each { |kind| refs[kind] } # every map exists, possibly empty
        context = ContextBuilder.new(user).build(locale: "en", now: Time.utc(2026, 12, 1, 18))
        executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(value) { value.to_s }, category_label: ->(name) { name })
        Book.new(user: user, context: context, refs: refs, tools: Ai::Tools.new(user: user, executor: executor, read_only: true))
      end

      def found(ref) = Observed.new(status: "found", ref: ref, candidates: [])

      def clarify(refs) = Observed.new(status: "clarify", ref: nil, candidates: refs.sort)

      def outcome(value) = Observed.new(status: value.status, ref: value.ref, candidates: value.candidates)

      private_class_method :observe_memory, :observe_database, :observe_record, :observe_tag, :seed, :found, :clarify, :outcome
    end
  end
end
