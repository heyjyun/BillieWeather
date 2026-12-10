module Finance
  # Row-level duplicate detection across files (P0-3). Port of packages/finance-core/src/ledger/dedupe.ts
  # (detectDuplicates); both replay packages/finance-core/fixtures/dedupe-cases.json.
  #
  # Account-scoped. For each incoming row in file order:
  #   - duplicate: same account + bank reference, or an exact date + amount + normalized description
  #     match with occurrence counting (an overlapping statement's rows are recognized; two genuine
  #     identical purchases are both kept);
  #   - review: a match only against a row whose account is unknown, or the same merchant written
  #     differently on the same day and amount, or an exact match with an entry the person typed;
  #   - new.
  # Rows are hashes: {id:, account:, date:, amount:, description:, reference:}. Amounts compare exactly.
  #
  # Rails only (PWA-030): a stored row may carry `trashed: true`, a bank row the person moved to the trash. It is
  # still the stored copy of that statement line, so an overlapping statement that repeats it is a duplicate
  # (reason "previously_deleted") and does not return to the totals; the person restores it from the trash if they
  # want it back. Live rows explain incoming rows first, and a trashed row is never a review candidate.
  class DuplicateDetector
    Verdict = Data.define(:result, :of, :reason)

    def self.description_key(text)
      text.to_s.unicode_normalize(:nfkc).downcase.gsub(/\s+/, " ").strip
    end

    def self.call(existing, incoming)
      new(existing).classify(incoming)
    end

    # Existing stored rows of a user, in the shape the detector reads.
    def self.stored_rows(user, dates: nil, account_id: nil)
      # Receipt entries are matched by Finance::ReceiptReconciler (merchant identity, posting delay), not here.
      # Entries awaiting the bank's settlement are matched by Finance::Settlements::Reconciler, which attaches the
      # bank row as their settlement instead of discarding it as a duplicate.
      # A statement row already used as an entry's bank settlement (settled_into) is not live but is still stored:
      # an overlapping statement that repeats it must be recognized as a duplicate, not imported again.
      # A trashed bank row (it has a statement) is still stored; a trashed typed entry is not bank evidence.
      scope = Transaction.where(user_id: user.id, superseded_by_id: nil).where.not(entry_origin: "receipt")
        .where("deleted_at IS NULL OR statement_id IS NOT NULL")
        .where(settlement_status: "not_required").where.not(bank_posting_status: "pending")
      scope = scope.where(booked_on: dates) if dates
      # An unknown account must remain a review candidate; a different known account cannot match.
      scope = scope.where(bank_account_id: [account_id, nil]) if account_id
      scope.order(:id).pluck(:id, :bank_account_id, :booked_on, :amount, :original_description, :deleted_at, :entry_origin).map do |id, account, date, amount, description, deleted_at, origin|
        row = {id: id, account: account, date: date, amount: amount, description: description, reference: nil}
        row[:trashed] = true if deleted_at
        row[:review_only] = true if origin == "manual"
        row
      end
    end

    def initialize(existing)
      @by_reference = Hash.new { |hash, key| hash[key] = [] }
      @by_key = Hash.new { |hash, key| hash[key] = [] }
      @by_date_amount = Hash.new { |hash, key| hash[key] = [] }
      live, trashed = existing.partition { |row| !row[:trashed] }
      (live + trashed).each do |row|
        @by_reference[row[:reference]] << row if row[:reference].present? && !row[:review_only]
        @by_key[key_for(row)] << row
        @by_date_amount[[row[:date].to_s, amount(row)]] << row
      end
    end

    def classify(incoming)
      occurrences = Hash.new(0)
      incoming.map do |row|
        if row[:reference].present?
          match = @by_reference[row[:reference]].find { |candidate| candidate[:account] == row[:account] }
          next Verdict.new(result: "duplicate", of: match[:id], reason: match[:trashed] ? "previously_deleted" : "bank_reference") if match
        end
        key = key_for(row)
        seen = (occurrences[[row[:account], key]] += 1)
        matching = @by_key.fetch(key, [])
        same = matching.select { |candidate| !candidate[:review_only] && candidate[:account] == row[:account] }
        if seen <= same.length
          match = same[seen - 1]
          next Verdict.new(result: "duplicate", of: match[:id], reason: match[:trashed] ? "previously_deleted" : "overlap")
        end
        excess = seen - same.length
        candidates = matching.reject { |candidate| candidate[:trashed] }
        typed = candidates.select { |candidate| candidate[:review_only] && candidate[:account] == row[:account] }
        if excess <= typed.length
          next Verdict.new(result: "review", of: typed[excess - 1][:id], reason: "manual_match")
        end
        unknown = candidates.select { |candidate| candidate[:account] != row[:account] && (candidate[:account].nil? || row[:account].nil?) }
        if excess - typed.length <= unknown.length
          next Verdict.new(result: "review", of: unknown[excess - typed.length - 1][:id], reason: "unknown_account")
        end
        merchant = Categorizer.merchant_key(row[:description])
        if merchant
          near = @by_date_amount.fetch([row[:date].to_s, amount(row)], []).find do |candidate|
            !candidate[:trashed] && candidate[:account] == row[:account] && self.class.description_key(candidate[:description]) != self.class.description_key(row[:description]) &&
              Categorizer.merchant_key(candidate[:description]) == merchant
          end
          next Verdict.new(result: "review", of: near[:id], reason: "near_match") if near
        end
        Verdict.new(result: "new", of: nil, reason: nil)
      end
    end

    private

    def amount(row)
      BigDecimal(row[:amount].to_s)
    end

    def key_for(row)
      [row[:date].to_s, amount(row), self.class.description_key(row[:description])]
    end
  end
end
