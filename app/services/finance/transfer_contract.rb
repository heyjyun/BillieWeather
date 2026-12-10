module Finance
  # The Rails side of the versioned financial transfer contract (docs/architecture/financial-transfer-contract.md):
  # what a statement uploaded from a local book may say about each row beyond date, text and amount, and how it is
  # stored so that nothing is reinterpreted.
  #
  # Version 1 is the upload as it was before 2026-12-10: every row is a posted row in the statement's currency.
  # Version 2 adds, per row: the original identifier, the recorded denomination, the original amount, the lifecycle
  # (bank posting, settlement and reconciliation status), the confirmed settlements, FX evidence, the note and the
  # dimensions; and per statement the relationships between rows (refunds, transfers, reversals, settlement evidence).
  #
  # A fact this server cannot store safely is never dropped: the whole statement is refused with the row and the
  # reason (Refused), and nothing is written.
  module TransferContract
    CURRENT = 2
    SUPPORTED = [1, 2].freeze
    MAX_ALLOCATIONS = 20
    MAX_TAGS = 30
    MAX_LINKS = 50_000
    UUID = /\A[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z/
    DECIMAL = /\A-?\d{1,24}(?:\.\d{1,12})?\z/
    ISO_DATE = /\A\d{4}-\d\d-\d\d\z/
    RECONCILIATION = %w[unreconciled suggested reconciled].freeze
    RATE_SOURCES = %w[none derived disclosed].freeze
    # duplicate_of is the destination's own review state (ImportPlan decides it again); it does not travel.
    LINK_TYPES = %w[transfer card_payment refund_of pending_to_posted].freeze

    # The message is well-formed but states something this server cannot store without changing its meaning.
    class Refused < StandardError
      attr_reader :code, :rows

      def initialize(code, rows = [])
        @code = code.to_s
        @rows = rows
        super(@code)
      end
    end

    # The message is not a valid message of its version.
    class Malformed < StandardError; end

    # A client states a version this server does not implement.
    class UnsupportedVersion < StandardError; end

    module_function

    def descriptor = {current: CURRENT, supported: SUPPORTED}

    # 1 when the upload names no version (every app before the contract existed).
    def version!(payload)
      raw = payload[:contract_version]
      return 1 if raw.nil?
      raise UnsupportedVersion unless raw.is_a?(Integer) && SUPPORTED.include?(raw)
      raw
    end

    # The version 2 facts of one uploaded row. `base` is the already validated version 1 part. Raises Malformed;
    # a refusal is returned in `:refusal` so that every refused row of a statement is reported together.
    def parse_row(raw, base, statement_currency)
      facts = {refusal: nil}
      facts[:uuid] = optional(raw, :uuid) { |v| v.is_a?(String) && v.match?(UUID) }
      facts[:source_currency] = currency(raw, :source_currency, facts)
      facts[:original_currency] = currency(raw, :original_currency, facts)
      facts[:original_amount] = decimal(raw, :original_amount, scale: 4)
      raise Malformed if facts[:original_amount] && facts[:original_currency].nil? && facts[:refusal].nil?
      facts[:bank_posting_status] = status(raw, :bank_posting_status, Transaction::BANK_POSTING_STATUSES, "posted", facts)
      facts[:settlement_status] = status(raw, :settlement_status, Transaction::SETTLEMENT_STATUSES, "not_required", facts)
      facts[:reconciliation_status] = status(raw, :reconciliation_status, RECONCILIATION, "unreconciled", facts)
      facts[:settled_amount] = decimal(raw, :settled_amount, scale: 4)
      facts[:settled_currency] = currency(raw, :settled_currency, facts)
      facts[:settled_on] = date(raw, :settled_on)
      facts[:allocations] = allocations(raw[:settlement_allocations], facts)
      denomination = facts[:source_currency] || statement_currency
      facts[:settlement_fx] = quote(raw[:settlement_fx], denomination, facts)
      facts[:confirmed_fx] = quote(raw[:confirmed_fx], denomination, facts)
      facts[:settled_into] = optional(raw, :settled_into) { |v| v.is_a?(String) && v.match?(UUID) }
      facts[:reverses] = optional(raw, :reverses) { |v| v.is_a?(String) && v.match?(UUID) }
      facts[:note] = optional(raw, :note) { |v| v.is_a?(String) && v.length <= 1000 }.presence
      facts[:merchant] = name(raw, :merchant)
      facts[:project] = name(raw, :project)
      tags = raw[:tags]
      raise Malformed unless tags.nil? || (tags.is_a?(Array) && tags.length <= MAX_TAGS && tags.all? { |tag| dimension_name?(tag) })
      facts[:tags] = Array(tags).map(&:squish).uniq(&:downcase)
      facts[:category_source] = optional(raw, :category_source) { |v| Domain::CATEGORY_SOURCES.include?(v) } || "file"
      facts[:refusal] ||= inconsistency(facts, base)
      facts
    end

    # [{type:, from:, to:, amount:, status:, decided_by:}] or raises Malformed.
    def parse_links(value)
      return [] if value.nil?
      raise Malformed unless value.is_a?(Array) && value.length <= MAX_LINKS
      value.filter_map do |item|
        raise Malformed unless item.respond_to?(:key?) && item.respond_to?(:[])
        type = item[:type]
        raise Malformed unless type.is_a?(String)
        next nil unless LINK_TYPES.include?(type)
        from = item[:from]
        to = item[:to]
        amount = decimal(item, :amount, scale: 2)
        valid = from.is_a?(String) && from.match?(UUID) && (to.nil? || (to.is_a?(String) && to.match?(UUID))) && from != to &&
          Domain::LINK_STATUSES.include?(item[:status]) && Domain::DECIDED_BY.include?(item[:decided_by]) && (amount.nil? || !amount.negative?)
        raise Malformed unless valid
        {type: type, from: from, to: to, amount: amount, status: item[:status], decided_by: item[:decided_by]}
      end
    end

    # The version 2 part of an upload: `raw_rows` as sent, `parsed` their validated version 1 parts (same order).
    def upload(user:, payload:, raw_rows:, parsed:, currency:)
      rows = raw_rows.zip(parsed).map { |raw, base| {base: base, facts: parse_row(raw, base, currency)} }
      Upload.new(user: user, statement_currency: currency, rows: rows, links: parse_links(payload[:links]))
    end

    def optional(raw, key)
      value = raw[key]
      return nil if value.nil?
      raise Malformed unless yield(value)
      value
    end

    def dimension_name?(value) = value.is_a?(String) && value.squish.present? && value.squish.length <= 60 && !value.match?(/\p{Cc}/)

    def name(raw, key)
      value = raw[key]
      return nil if value.nil?
      raise Malformed unless dimension_name?(value)
      value.squish
    end

    # A three-letter code the registry knows; a well-formed code it does not know is a refusal, not a guess.
    def currency(raw, key, facts)
      value = raw[key]
      return nil if value.nil?
      raise Malformed unless value.is_a?(String) && value.match?(/\A[A-Z]{3}\z/)
      return value if Fx::Registry::UNITS.key?(value)
      facts[:refusal] ||= "unsupported_currency"
      nil
    end

    def status(raw, key, allowed, default, facts)
      value = raw[key]
      return default if value.nil?
      raise Malformed unless value.is_a?(String) && value.length <= 40
      return value if allowed.include?(value)
      facts[:refusal] ||= "unknown_lifecycle"
      default
    end

    # Exact decimal text only: a JSON number has already been through a binary float.
    def decimal(raw, key, scale:)
      value = raw[key]
      return nil if value.nil?
      raise Malformed unless value.is_a?(String) && value.match?(DECIMAL)
      amount = BigDecimal(value)
      raise Malformed unless amount == amount.round(scale) && amount.abs < 10**((scale == 2) ? 13 : 24)
      amount
    end

    def date(raw, key)
      value = raw[key]
      return nil if value.nil?
      raise Malformed unless value.is_a?(String) && value.match?(ISO_DATE)
      Date.iso8601(value)
    rescue Date::Error
      raise Malformed
    end

    def allocations(value, facts)
      return [] if value.nil?
      raise Malformed unless value.is_a?(Array) && value.length <= MAX_ALLOCATIONS
      value.map do |item|
        raise Malformed unless item.respond_to?(:key?) && item.respond_to?(:[])
        rate_source = item[:rate_source] || "none"
        raise Malformed unless RATE_SOURCES.include?(rate_source)
        rate = decimal(item, :rate, scale: 12)
        rate_from = currency(item, :rate_from, facts)
        fee = decimal(item, :fee_amount, scale: 4)
        reference = optional(item, :bank_reference) { |v| v.is_a?(String) && v.length <= 120 }
        source = optional(item, :source) { |v| v.is_a?(String) && v.match?(UUID) }
        shared = optional(item, :settlement) { |v| v.is_a?(String) && v.match?(UUID) }
        parts = optional(item, :settlement_parts) { |v| shared && v.is_a?(Integer) && v >= 2 }
        allocation = {settled_amount: decimal(item, :settled_amount, scale: 4), settled_currency: currency(item, :settled_currency, facts),
                      settlement_date: date(item, :settlement_date), original_amount: decimal(item, :original_amount, scale: 4),
                      rate: rate, rate_from: rate_from, rate_source: rate_source, fee_amount: fee, bank_reference: reference.presence, source: source,
                      settlement: shared, settlement_parts: parts}
        well_formed = allocation[:settled_amount] && !allocation[:settled_amount].zero? && allocation[:settlement_date] &&
          (allocation[:settled_currency] || facts[:refusal]) && ((rate_source == "none") ? rate.nil? : (rate&.positive? && (rate_from || facts[:refusal]))) &&
          (fee.nil? || !fee.negative?)
        raise Malformed unless well_formed
        allocation
      end
    end

    # {from:, to:, rate:, source:, on:}: the evidence a person recorded on the website for this row, or nil.
    def quote(value, denomination, facts)
      return nil if value.nil?
      raise Malformed unless value.respond_to?(:key?) && value.respond_to?(:[])
      from, to, rate, source, on = value[:from], value[:to], value[:rate], value[:source], value[:on]
      shaped = [from, to].all? { |code| code.is_a?(String) && code.match?(/\A[A-Z]{3}\z/) } && rate.is_a?(String) && rate.match?(DECIMAL) &&
        BigDecimal(rate).positive? && source.is_a?(String) && source.length.between?(1, 120) && on.is_a?(String) && on.match?(ISO_DATE)
      raise Malformed unless shaped
      unless [from, to].all? { |code| Fx::Registry::UNITS.key?(code) }
        facts[:refusal] ||= "unsupported_currency"
        return nil
      end
      # A quote for another denomination than the row's would convert the wrong amount.
      if from != denomination || from == to
        facts[:refusal] ||= "inconsistent_fx_evidence"
        return nil
      end
      {"from" => from, "to" => to, "rate" => rate, "source" => source, "on" => on}
    end

    # The states the settlement cache may be in, checked against the allocations that explain it. The cache is
    # rebuilt by the recorder from those allocations, so a row whose statuses and allocations disagree cannot be stored.
    def inconsistency(facts, base)
      settled = %w[settled partially_settled].include?(facts[:settlement_status])
      list = facts[:allocations]
      if settled
        return "settlement_evidence_missing" if list.empty?
        return "inconsistent_lifecycle" if facts[:bank_posting_status] == "cancelled" || facts[:settled_amount].nil? || facts[:settled_currency].nil?
        return "inconsistent_lifecycle" unless list.all? { |a| a[:settled_currency] == facts[:settled_currency] }
        return "inconsistent_lifecycle" unless list.sum { |a| a[:settled_amount] } == facts[:settled_amount]
        return "inconsistent_lifecycle" unless list.all? { |a| a[:settled_amount].negative? == base[:amount].negative? }
        # The recorder posts a fully settled entry and keeps a partly settled one pending; any other pair is not a
        # state it can produce.
        expected = (facts[:settlement_status] == "settled") ? "posted" : "pending"
        return "inconsistent_lifecycle" unless facts[:bank_posting_status] == expected
      elsif list.any? || facts[:settled_amount] || facts[:settled_currency] || facts[:settled_on]
        return "inconsistent_lifecycle"
      end
      nil
    end

    # Applies the version 2 facts of one statement. Call inside the per-user lock and transaction of the upload.
    class Upload
      attr_reader :summary

      # rows: [{base: <version 1 row>, facts: <parse_row>}], links: parse_links
      def initialize(user:, statement_currency:, rows:, links:)
        @user = user
        @currency = statement_currency
        @rows = rows
        @links = links
        @summary = {relationships_dropped: 0, reconciliation_reset: 0, identifiers_reissued: 0, auto_settled: 0}
      end

      # [{index:, reason:}] for the rows this server refuses. `account_known`: whether the upload names an account;
      # without one a settled row has no subledger to post to.
      def refusals(account_known)
        @rows.each_with_index.filter_map do |row, index|
          reason = row[:facts][:refusal]
          reason ||= "settlement_needs_account" if row[:facts][:allocations].any? && !account_known
          reason && {index: index, reason: reason}
        end
      end

      # The rows for Finance::ImportPlan, with their lifecycle columns. A settled row is inserted as awaiting its
      # settlement and then settled by the recorder (the only writer of settlements) in `apply!`.
      def plan_rows
        assign_identifiers
        merchants = dimension_ids(Merchant, @rows.filter_map { |row| row[:facts][:merchant] })
        projects = dimension_ids(Project, @rows.filter_map { |row| row[:facts][:project] })
        @rows.map do |row|
          facts = row[:facts]
          awaiting = facts[:allocations].any?
          row[:base].merge(uuid: facts[:stored_uuid], source_currency: facts[:source_currency],
            original_amount: facts[:original_amount], original_currency: facts[:original_currency],
            bank_posting_status: awaiting ? "pending" : facts[:bank_posting_status],
            settlement_status: awaiting ? "unsettled" : facts[:settlement_status], reconciliation_status: "unreconciled",
            settlement_fx: facts[:settlement_fx], confirmed_fx: facts[:confirmed_fx], note: facts[:note],
            merchant_id: facts[:merchant] && merchants.fetch(facts[:merchant].downcase),
            project_id: facts[:project] && projects.fetch(facts[:project].downcase), category_source: facts[:category_source])
        end
      end

      # Stores the planned rows of `plan` (a Finance::ImportPlan built from `plan_rows`) for `statement`, then the
      # version 2 facts. Returns the summary for the response.
      def store!(plan, statement, account)
        ids = insert!(plan, statement)
        apply!(ids, account)
        # The destination's own automation runs last, on facts that are already complete: an uploaded bank row may
        # settle an entry that was waiting in the cloud, exactly as a website import of the same file would.
        if ids.any? && Transaction.live.where(user_id: @user.id).pending_settlement.exists?
          before = Transaction.where(id: ids).where.not(settled_into_id: nil).count
          Settlements::Reconciler.new(@user, actor: "import").after_import(ids)
          @summary[:auto_settled] = Transaction.where(id: ids).where.not(settled_into_id: nil).count - before
        end
        @summary
      end

      # ImportPlan#insert! without its settlement reconciler: the device states which rows are settled and by what,
      # so the recorder must record those settlements before any automatic matching looks at the new rows.
      # (app/services/finance/import_plan.rb belongs to another workstream; when it offers a way to insert without
      # reconciling, call that instead.)
      def insert!(plan, statement)
        now = Time.current
        ids = []
        plan.rows.each_slice(500) do |batch|
          result = Transaction.insert_all!(batch.map { |attributes| attributes.merge(user_id: @user.id, statement_id: statement.id, created_at: now, updated_at: now) }, returning: [:id])
          ids.concat(result.rows.flatten)
        end
        plan.flagged.each do |index, existing_id|
          TransactionLink.create!(user: @user, link_type: "duplicate_of", from_transaction_id: ids[index], to_transaction_id: existing_id, status: "suggested", decided_by: "auto")
        end
        ReceiptReconciler.new(@user, actor: "import").after_import(ids) if ids.any? && Receipt.where(user_id: @user.id, status: Receipt::OPEN_STATUSES).exists?
        ids
      end

      # Tags, settlements, relationships and the reconciliation state of the inserted rows.
      def apply!(ids, account)
        stored = Transaction.where(user_id: @user.id, id: ids).index_by(&:uuid)
        @rows.each { |row| row[:record] = stored[row[:facts][:stored_uuid]] } # nil: left out as a duplicate of a stored row
        @by_wire = @rows.select { |row| row[:record] && row[:facts][:uuid] }.to_h { |row| [row[:facts][:uuid], row[:record]] }
        tag!
        ensure_subledgers(account)
        settle!(account)
        reverse!
        link!
        reconcile!
        @summary
      end

      private

      # An identifier already used by any row (this person's or someone else's) is not reused: the new row gets a
      # fresh one and the relationships of this upload still resolve through the uploaded value.
      def assign_identifiers
        wanted = @rows.filter_map { |row| row[:facts][:uuid] }
        raise Malformed if wanted.uniq.length != wanted.length
        taken = wanted.empty? ? [] : Transaction.where(uuid: wanted).pluck(:uuid)
        @rows.each do |row|
          facts = row[:facts]
          reissued = facts[:uuid].nil? || taken.include?(facts[:uuid])
          @summary[:identifiers_reissued] += 1 if facts[:uuid] && reissued
          facts[:stored_uuid] = reissued ? SecureRandom.uuid : facts[:uuid]
        end
      end

      def dimension_ids(model, names)
        names.uniq(&:downcase).to_h do |name|
          record = model.where(user_id: @user.id).find_by("lower(name) = ?", name.downcase) || model.create!(user: @user, name: name)
          [name.downcase, record.id]
        end
      rescue ActiveRecord::RecordInvalid
        raise Refused, "invalid_dimension"
      end

      def tag!
        tags = dimension_ids(Tag, @rows.flat_map { |row| row[:record] ? row[:facts][:tags] : [] })
        pairs = @rows.flat_map { |row| row[:record] ? row[:facts][:tags].map { |tag| {user_id: @user.id, transaction_id: row[:record].id, tag_id: tags.fetch(tag.downcase)} } : [] }
        TransactionTag.insert_all!(pairs) if pairs.any?
      end

      # A posted row in another currency than the account's is a confirmed posting in that currency's subledger.
      def ensure_subledgers(account)
        return unless account
        @rows.each do |row|
          code = row[:facts][:source_currency]
          next unless row[:record] && code && code != account.currency && row[:facts][:allocations].empty? && %w[posted reversed].include?(row[:facts][:bank_posting_status])
          AccountCurrencyLedger.ensure!(account, code, origin: "posting")
        end
      end

      # Confirmed settlements, oldest first, through the recorder; then the result is compared with what the
      # device stated. A difference refuses the statement: the cache is never written by hand.
      def settle!(account)
        # The row's reason is the recorder's own code; the statement's error names the family.
        refuse = lambda do |index, reason|
          code = %w[settlement_evidence_missing settlement_mismatch].include?(reason) ? reason : "settlement_refused"
          raise Refused.new(code, [{index: index, reason: reason}])
        end
        shared = Hash.new { |hash, key| hash[key] = [] }
        @rows.each_with_index do |row, index|
          record = row[:record]
          next if record.nil? || row[:facts][:allocations].empty?
          own, grouped = row[:facts][:allocations].partition { |allocation| allocation[:settlement].nil? }
          grouped.each { |allocation| shared[allocation[:settlement]] << [row, index, allocation] }
          list = own.sort_by.with_index { |allocation, position| [allocation[:settlement_date], position] }
          list.each_with_index do |allocation, position|
            source = allocation[:source] && own_row(allocation[:source])
            refuse.call(index, "settlement_evidence_missing") if allocation[:source] && source.nil?
            Settlements::Recorder.attach!(transaction: record, amount: allocation[:settled_amount], currency: allocation[:settled_currency],
              on: allocation[:settlement_date], rate: ((allocation[:rate_source] == "disclosed") ? allocation[:rate] : nil), rate_source: "disclosed",
              fee: allocation[:fee_amount], bank_reference: allocation[:bank_reference], source_row: source,
              original_portion: allocation[:original_amount],
              final: position == list.length - 1 && grouped.empty? && row[:facts][:settlement_status] == "settled",
              decided_by: "import", actor: "import")
          end
        rescue Settlements::Recorder::Error => error
          refuse.call(index, "settlement_#{error.code}")
        end
        # One settlement that covers several rows (a payout): every row it covers must be in this upload.
        shared.each_value do |parts|
          index = parts.first[1]
          first = parts.first[2]
          # One payout has one date, currency, bank reference and evidence row.
          # attach_many! cannot retain an FX quote or fee for individual parts.
          fields = %i[settlement_date settled_currency bank_reference source]
          parts.each do |_, row_index, allocation|
            unless allocation.values_at(*fields) == first.values_at(*fields) && allocation[:rate_source] == "none" &&
                allocation[:rate_from].nil? && allocation[:fee_amount].nil?
              refuse.call(row_index, "settlement_mismatch")
            end
          end
          source = first[:source] && own_row(first[:source])
          complete = parts.map { |row, _, _| row[:record].id }.uniq.length == parts.length &&
            parts.all? { |_, _, allocation| allocation[:settlement_parts] == parts.length }
          refuse.call(index, "settlement_evidence_missing") if (first[:source] && source.nil?) || !complete
          evidence = source && @rows.find { |row| row[:record]&.id == source.id }
          if (target = evidence&.dig(:facts, :settled_into))
            target_part = parts.index { |row, _, _| row[:facts][:uuid] == target }
            refuse.call(index, "settlement_evidence_missing") unless target_part
            # The recorder retires evidence into the first entry. Use its declared target, regardless of wire order.
            parts.unshift(parts.delete_at(target_part))
          end
          Settlements::Recorder.attach_many!(parts: parts.map { |row, _, allocation| {transaction: row[:record], amount: allocation[:settled_amount], original_portion: allocation[:original_amount]} },
            currency: first[:settled_currency], on: first[:settlement_date], account: account, bank_reference: first[:bank_reference], source_row: source,
            decided_by: "import", actor: "import")
        rescue Settlements::Recorder::Error => error
          refuse.call(index, "settlement_#{error.code}")
        end
        @rows.each_with_index do |row, index|
          record = row[:record]
          facts = row[:facts]
          next if record.nil?
          if facts[:allocations].any?
            record.reload
            same = record.settlement_status == facts[:settlement_status] && record.bank_posting_status == facts[:bank_posting_status] &&
              record.settled_amount == facts[:settled_amount] && record.settled_currency == facts[:settled_currency]
            refuse.call(index, "settlement_mismatch") unless same
          end
          # A row set aside as settlement evidence must be the source of a settlement that travelled with it; a row
          # whose entry did not travel stays live (the rule of the device download: the bank row is then the record).
          target = facts[:settled_into] && own_row(facts[:settled_into])
          refuse.call(index, "settlement_evidence_missing") if target && record.reload.settled_into_id != target.id
        end
      end

      def reverse!
        @rows.each do |row|
          next unless row[:record] && row[:facts][:reverses]
          original = own_row(row[:facts][:reverses])
          if original.nil? || original.id == row[:record].id || Transaction.exists?(reverses_transaction_id: original.id)
            @summary[:relationships_dropped] += 1
          else
            row[:record].update_columns(reverses_transaction_id: original.id)
          end
        end
      end

      def link!
        @suggested = Set.new
        @links.each do |link|
          from = own_row(link[:from])
          to = link[:to] && own_row(link[:to])
          # Both ends must be in this upload or already in the cloud; a relationship to a row that is not there is
          # counted, never attached to something else.
          if from.nil? || (link[:to] && to.nil?) || !(uploaded?(from) || (to && uploaded?(to)))
            @summary[:relationships_dropped] += 1
            next
          end
          existing = TransactionLink.find_by(user_id: @user.id, link_type: link[:type], from_transaction_id: from.id, to_transaction_id: to&.id)
          next if existing # the recorder already recorded a confirmed pending_to_posted pair
          TransactionLink.create!(user: @user, link_type: link[:type], from_transaction: from, to_transaction: to, amount: link[:amount],
            status: link[:status], decided_by: link[:decided_by])
          @suggested << from.id << to&.id if link[:status] == "suggested"
        end
      rescue ActiveRecord::RecordInvalid, ActiveRecord::RecordNotUnique, ActiveRecord::StatementInvalid
        raise Refused, "relationship_refused"
      end

      # "reconciled" is the recorder's statement about evidence stored here, and "suggested" names an open suggestion.
      # Where that evidence did not travel the row starts as unreconciled, and the response says how many did.
      def reconcile!
        @rows.each do |row|
          record = row[:record]
          next unless record
          wanted = row[:facts][:reconciliation_status]
          actual = record.reload.reconciliation_status
          next if wanted == actual
          if wanted == "suggested" && actual == "unreconciled" && @suggested.include?(record.id)
            record.update_columns(reconciliation_status: "suggested")
          elsif wanted != "unreconciled"
            @summary[:reconciliation_reset] += 1
          end
        end
      end

      def uploaded?(record) = @rows.any? { |row| row[:record]&.id == record.id }

      # A row of this upload by the identifier the device sent, else this person's stored row with that identifier.
      def own_row(uuid)
        @by_wire[uuid] || Transaction.find_by(user_id: @user.id, uuid: uuid, deleted_at: nil)
      end
    end
  end
end
