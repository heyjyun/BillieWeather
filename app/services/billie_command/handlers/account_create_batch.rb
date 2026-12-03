require "securerandom"

module BillieCommand
  module Handlers
    # account.create_batch: the accounts a person described, as billie-actions/1 operations the person
    # reviewed and edited. Persistence is Finance::AccountCapture's (the same validation, duplicate refusal,
    # all-or-nothing batch, audit events, idempotency by key and undo as the Accounts assistant), so the
    # command bar and the Accounts page create accounts identically. A credit line shared by several cards
    # is saved as ONE liability carrying its cards; the amount owed stays unknown unless stated.
    class AccountCreateBatch < Base
      L = Intelligence::ActionLanguage

      def prepare(step, lock: false)
        operations = step.params["operations"]
        rows = begin
          L.capture_rows(operations)
        rescue L::Invalid => error
          raise Refused, error.code
        end
        validate!(rows)
        duplicates = rows.select { |row| duplicate?(row) }.map { |row| row["name"] }
        raise Refused, "duplicate" if duplicates.any?
        key = step.params["batch_key"].to_s.match?(Finance::AccountCapture::UUID) ? step.params["batch_key"] : stable_key(rows)
        Outcome.new(card: card(operations, rows), operations: rows.map { |row| {op: "create", target: {kind: "account", label: row["name"]}} },
          versions: {"rows" => Digest::SHA256.hexdigest(rows.to_json)}, data: {rows: rows, key: key})
      end

      def execute(prepared)
        raise Refused, "nothing_selected" if prepared.data[:rows].empty?
        ids = capture.call(key: prepared.data[:key], rows: prepared.data[:rows], source: "text", confirmed: true)
        Outcome.new(card: prepared.card.merge(saved: true, ids: ids.map(&:to_s), url: url(:finance_accounts)), undo: {"key" => prepared.data[:key]})
      rescue Finance::AccountCapture::Duplicate
        raise Refused, "duplicate"
      rescue Finance::AccountCapture::Invalid
        raise Refused, "invalid_entry"
      end

      def undo(payload)
        capture.undo(payload["key"])
        {type: "undone", count: 1}
      rescue Finance::AccountCapture::Invalid, ActiveRecord::InvalidForeignKey
        raise Conflict
      end

      private

      def capture = @capture ||= Finance::AccountCapture.new(user, base_currency)

      # Every row is validated exactly as Finance::AccountCapture will validate it at execution.
      def validate!(rows)
        rows.each do |row|
          capture.attributes_for(row.except("origins", *Finance::AccountCapture::FACILITY))
          capture.facility_for(row)
        end
      rescue Finance::AccountCapture::Invalid, Date::Error
        raise Refused, "invalid_entry"
      end

      def duplicate?(row)
        user.finance_bank_accounts.where("LOWER(COALESCE(NULLIF(custom_name,''), name)) = LOWER(?)", row["name"]).exists?
      end

      # Without a planner key (a System 2 plan): one key per person and row set, so a retry replays.
      def stable_key(rows) = Digest::UUID.uuid_v5(Digest::UUID::OID_NAMESPACE, "billie-account-batch:#{user.id}:#{Digest::SHA256.hexdigest(rows.to_json)}")

      # The editable preview: every operation with its fields' values and states (stated / inferred / derived /
      # unknown / edited), its dependencies and the facts left unknown. No internal ids, no raw JSON for people.
      def card(operations, rows)
        {type: "account_batch", accounts: rows.size, liabilities: rows.count { |row| row["type"] == "credit_card" },
         items: operations.map do |op|
           {ref: op["ref"], entity: op["entity"], selected: op["selected"], depends_on: op["depends_on"], unknown: op["unknown"],
            settles: op["relationships"].find { |r| r["type"] == "settles_into" }&.dig("detail"),
            fields: op["fields"].transform_values { |f| f.slice("value", "state", "editable", "note") }}
         end}
      end
    end
  end
end
