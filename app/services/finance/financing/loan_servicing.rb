module Finance
  module Financing
    # The canonical servicing data of one loan (docs/handoff/fixed-assets/REPAYMENTS.md § Loan servicing):
    #
    #   day_count        loan-level interest day-count convention (RepaymentSplit::DAY_COUNTS)
    #   fees, escrow     amounts the lender collects with EVERY scheduled payment (nil = none / not stated)
    #   rate periods     effective-dated nominal annual rates. A period applies from its effective date until the next
    #                    one; a period without a date applies from the start of the loan. With no periods at all, the
    #                    loan terms' contractual_rate applies on every date (a fixed-rate loan).
    #
    # Everything that splits or projects a loan payment reads this (LoanPayments, RepaymentRecorder, the Financing page,
    # Billie, Recurring & Bills); nothing else stores a day count, a per-payment fee / escrow or a rate history.
    #
    # Every change is audited (AuditEvent subject "LoanServicing", before / after) and can be undone while nothing changed
    # since. Changing fees / escrow re-syncs the loan's repayment rule amount (the forecast's only source of the
    # payment); adding a rate that is already in force updates LoanTerms#contractual_rate (the "current rate").
    #
    # The profile and its rate periods are saved together under the user's existing write lock. Keep
    # the versioned legacy document in sync so the previous application can still serve a rollback.
    class LoanServicing
      class Invalid < Ledger::Invalid; end

      SUBJECT = "LoanServicing".freeze
      KIND = "loan_servicing".freeze
      SCHEMA = 1

      Period = Data.define(:effective_on, :annual_rate, :source, :note)
      Profile = Data.define(:loan_id, :day_count, :fees, :escrow, :periods, :version, :stored) do
        # The nominal annual rate in force on `date` (BigDecimal) or nil when unknown.
        def rate_on(date, fallback: nil)
          return fallback if periods.empty?
          period = periods.select { |p| p.effective_on.nil? || p.effective_on <= date }.max_by { |p| p.effective_on || Date.new(0) }
          period&.annual_rate
        end

        # [[from, to, rate]] covering (from, to] -- the rate segments of an interest period; nil rate = unknown.
        def segments(from, to, fallback: nil)
          return [[from, to, fallback]] if periods.empty?
          cuts = periods.filter_map(&:effective_on).select { |d| d > from && d < to }.sort.uniq
          bounds = [from] + cuts + [to]
          bounds.each_cons(2).map { |a, b| [a, b, rate_on(a, fallback: fallback)] }
        end

        def variable? = periods.size > 1
      end

      def initialize(user, actor: "user")
        @user = user
        @actor = actor
      end

      # The loan's profile. Without a stored document: the legacy servicing hash of its repayment rule (f3f35bab kept
      # day_count / escrow / fees in the rule template) or the defaults (periodic, no fees / escrow, terms rate).
      def for(loan)
        document = read_document(loan)
        return profile(loan, document) if document
        legacy = legacy_rule_hash(loan)
        Profile.new(loan_id: loan.id, day_count: legacy["day_count"].presence_in(RepaymentSplit::DAY_COUNTS) || "periodic",
          fees: money(legacy["fees"]), escrow: money(legacy["escrow"]), periods: [], version: 0, stored: false)
      end

      # Sets day count / fees / escrow (only the keys given). Returns the AuditEvent.
      def update!(loan, **changes)
        loan = own_loan!(loan)
        changes = changes.transform_keys(&:to_s).slice("day_count", "fees", "escrow")
        raise Invalid, "day_count_invalid" if changes.key?("day_count") && !RepaymentSplit::DAY_COUNTS.include?(changes["day_count"].to_s)
        %w[fees escrow].each { |key| changes[key] = money!(changes[key], key) if changes.key?(key) }
        mutate(loan, "update") do |doc|
          doc["day_count"] = changes["day_count"].to_s if changes.key?("day_count")
          %w[fees escrow].each { |key| doc[key] = changes[key]&.positive? ? changes[key].to_s("F") : nil if changes.key?(key) }
          doc
        end
      end

      # Adds (or replaces the rate of) a rate period effective on `effective_on`. The first change also records the
      # rate that applied before it (the terms' contractual_rate) as the period from the start, so history is kept.
      def add_rate!(loan, effective_on:, annual_rate:, note: nil, source: "user")
        loan = own_loan!(loan)
        date = effective_on.is_a?(Date) ? effective_on : begin
          Date.iso8601(effective_on.to_s)
        rescue
          raise(Invalid, "date_invalid")
        end
        rate = rate!(annual_rate)
        terms = LoanTerms.find_by(user_id: @user.id, bank_account_id: loan.id)
        raise Invalid, "rate_before_origination" if terms&.origination_on && date < terms.origination_on
        event = mutate(loan, "update") do |doc|
          periods = doc["rate_periods"]
          if periods.empty? && terms&.contractual_rate && (terms.origination_on.nil? || date > terms.origination_on)
            periods << {"effective_on" => nil, "annual_rate" => terms.contractual_rate.to_d.to_s("F"), "source" => "terms", "note" => nil}
          end
          periods.reject! { |p| p["effective_on"] == date.iso8601 }
          periods << {"effective_on" => date.iso8601, "annual_rate" => rate.to_s("F"), "source" => source.to_s.first(20), "note" => note.to_s.strip.first(200).presence}
          doc["rate_periods"] = periods.sort_by { |p| p["effective_on"].to_s }
          doc
        end
        sync_current_rate!(loan, terms)
        event
      end

      def remove_rate!(loan, effective_on:)
        loan = own_loan!(loan)
        key = effective_on.to_s
        raise Invalid, "rate_not_found" unless self.for(loan).periods.any? { |p| p.effective_on&.iso8601 == key }
        event = mutate(loan, "update") { |doc|
          doc["rate_periods"].reject! { |p| p["effective_on"] == key }
          doc
        }
        sync_current_rate!(loan, LoanTerms.find_by(user_id: @user.id, bank_account_id: loan.id))
        event
      end

      # Restores the profile as it was before `event_id`, refused when anything changed since (changed_since).
      def undo!(event_id)
        User.find(@user.id).with_lock do
          event = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: "update").find_by(id: event_id)
          raise Invalid, "not_found" unless event
          loan = @user.finance_bank_accounts.find_by(id: event.subject_id) or raise(Invalid, "loan_invalid")
          current = read_document(loan) || blank_document(loan)
          raise Invalid, "changed_since" unless current["version"].to_i == event.changes_data.dig("after", "version").to_i
          restored = (event.changes_data["before"].presence || blank_document(loan)).merge("version" => current["version"].to_i + 1)
          write_document(loan, restored)
          AuditEvent.record!(user: @user, action: "delete", subject: [SUBJECT, loan.id], actor: @actor, summary: loan.display_name,
            changes: {"before" => current, "after" => restored}, undo: {"mode" => "undo", "undone_event_id" => event.id})
        end
        loan = @user.finance_bank_accounts.find(AuditEvent.find(event_id).subject_id)
        sync_current_rate!(loan, LoanTerms.find_by(user_id: @user.id, bank_account_id: loan.id))
        LoanPayments.new(@user).sync_rule_amount!(loan)
        true
      end

      def history(loan, limit: 10)
        AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, subject_id: loan.id.to_s).newest_first.limit(limit).to_a
      end

      private

      def mutate(loan, action)
        event = nil
        User.find(@user.id).with_lock do
          before = read_document(loan)
          doc = deep_dup(before || seeded_document(loan))
          doc["rate_periods"] ||= []
          doc = yield(doc)
          doc["version"] = (before ? before["version"].to_i : 0) + 1
          write_document(loan, doc)
          event = AuditEvent.record!(user: @user, action: action, subject: [SUBJECT, loan.id], actor: @actor, summary: loan.display_name,
            changes: {"before" => before || {}, "after" => doc})
        end
        LoanPayments.new(@user).sync_rule_amount!(loan)
        event
      end

      # LoanTerms#contractual_rate is the rate in force today, so every screen that shows "the rate" agrees.
      def sync_current_rate!(loan, terms)
        return unless terms
        current = self.for(loan).rate_on(@user.finance_today)
        return if current.nil? || terms.contractual_rate&.to_d == current
        before = terms.contractual_rate
        terms.update!(contractual_rate: current)
        AuditEvent.record!(user: @user, action: "update", subject: terms, actor: @actor, summary: loan.display_name,
          changes: {"before" => {"contractual_rate" => before&.to_d&.to_s("F")}, "after" => {"contractual_rate" => current.to_s("F"), "reason" => "rate_period"}})
      end

      def profile(loan, doc)
        periods = Array(doc["rate_periods"]).map do |p|
          Period.new(effective_on: p["effective_on"] && Date.iso8601(p["effective_on"]), annual_rate: BigDecimal(p["annual_rate"].to_s),
            source: p["source"], note: p["note"])
        end
        Profile.new(loan_id: loan.id, day_count: doc["day_count"].presence_in(RepaymentSplit::DAY_COUNTS) || "periodic",
          fees: money(doc["fees"]), escrow: money(doc["escrow"]), periods: periods, version: doc["version"].to_i, stored: true)
      end

      def seeded_document(loan)
        legacy = legacy_rule_hash(loan)
        blank_document(loan).merge("day_count" => legacy["day_count"].presence_in(RepaymentSplit::DAY_COUNTS) || "periodic",
          "fees" => money(legacy["fees"])&.to_s("F"), "escrow" => money(legacy["escrow"])&.to_s("F"))
      end

      def blank_document(loan)
        {"schema" => SCHEMA, "bank_account_id" => loan.id, "day_count" => "periodic", "fees" => nil, "escrow" => nil, "rate_periods" => [], "version" => 0}
      end

      def legacy_rule_hash(loan)
        rule = LoanRecurringSync.new(@user).rule_for(loan)
        (rule && rule.template.is_a?(Hash) && rule.template["loan"].is_a?(Hash)) ? rule.template["loan"] : {}
      end

      # --- versioned storage, including upgrades from existing insight documents ---

      def scope = Insight.where(user_id: @user.id, kind: KIND)

      def row(loan) = scope.where("content ->> 'bank_account_id' = ?", loan.id.to_s).order(:id).first

      def read_document(loan)
        content = row(loan)&.content
        legacy = content if content.is_a?(Hash)
        profile = LoanServicingProfile.find_by(bank_account_id: loan.id, user_id: @user.id)
        return legacy unless profile
        return legacy if legacy && legacy["version"].to_i > profile.version

        blank_document(loan).merge("version" => profile.version, "day_count" => profile.day_count,
          "fees" => profile.fees&.to_s("F"), "escrow" => profile.escrow&.to_s("F"),
          "rate_periods" => profile.rate_periods.order(Arel.sql("effective_on ASC NULLS FIRST")).map do |period|
            {"effective_on" => period.effective_on&.iso8601, "annual_rate" => period.annual_rate.to_s("F"),
             "source" => period.source, "note" => period.note}
          end)
      end

      def write_document(loan, doc)
        profile = LoanServicingProfile.find_or_initialize_by(user_id: @user.id, bank_account_id: loan.id)
        profile.update!(doc.slice("version", "day_count", "fees", "escrow"))
        profile.rate_periods.delete_all
        Array(doc["rate_periods"]).each { |period| profile.rate_periods.create!(period) }

        record = row(loan) || Insight.new(user_id: @user.id, kind: KIND, source: "rules")
        record.content = doc
        record.generated_at = Time.current
        record.save!
      end

      # --- validation ---

      def own_loan!(loan)
        account = loan.is_a?(BankAccount) ? loan : @user.finance_bank_accounts.find_by(id: loan)
        raise Invalid, "loan_invalid" unless account && account.user_id == @user.id && account.account_type == "loan"
        account
      end

      def rate!(value)
        rate = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s.strip.delete("%,"), exception: false)
        raise Invalid, "rate_invalid" unless rate&.finite? && rate >= 0 && rate < 100
        rate
      end

      def money!(value, field)
        return nil if value.nil? || value.to_s.strip.empty?
        amount = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s.strip.delete(","), exception: false)
        raise Invalid, "#{field}_invalid" unless amount&.finite? && !amount.negative? && amount == amount.round(2) && amount < 10**13
        amount
      end

      def money(value)
        return nil if value.nil? || value.to_s.strip.empty?
        amount = value.is_a?(BigDecimal) ? value : BigDecimal(value.to_s, exception: false)
        (amount&.finite? && amount.positive?) ? amount : nil
      end

      def deep_dup(hash) = JSON.parse(JSON.generate(hash))
    end
  end
end
