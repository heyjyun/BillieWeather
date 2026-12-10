module Finance
  # The one writer of a ledger row's lifecycle columns (docs/architecture/transaction-lifecycle.md):
  #
  #   presence        deleted_at, superseded_by_id, settled_into_id
  #   settlement      bank_posting_status, settlement_status, settled_amount, settled_currency, settled_on
  #   reconciliation  reconciliation_status
  #
  # Every service that moves a row between states (Ledger, ReceiptReconciler, Settlements::Recorder and Reconciler,
  # Transaction's destroy hooks) calls a method here. Each method checks that the transition is allowed from the
  # row's current state, refuses it otherwise (Refused), and writes the columns without callbacks.
  # `test/services/finance/lifecycle_choke_point_test.rb` fails when any other file writes these columns.
  #
  # Callers hold the person's row lock and an open database transaction, and write the audit event: this module
  # decides what is allowed, the caller knows why it happened.
  module Lifecycle
    class Refused < StandardError
      attr_reader :code, :event, :from

      def initialize(code, event: nil, from: nil)
        @code, @event, @from = code.to_s, event, from
        super([code, event && "event=#{event}", from && "from=#{from}"].compact.join(" "))
      end
    end

    PRESENCE = %w[live trashed superseded retired].freeze
    # event => [state it is allowed from, state it leads to]. Anything else is refused.
    PRESENCE_EVENTS = {
      trash: %w[live trashed],
      restore: %w[trashed live],
      supersede: %w[live superseded],
      unsupersede: %w[superseded live],
      retire: %w[live retired],
      revive: %w[retired live]
    }.freeze

    # (bank_posting_status, settlement_status) pairs a row may rest in without confirmed settlement allocations.
    UNSETTLED_PAIRS = [%w[posted not_required], %w[pending not_required], %w[pending unsettled], %w[posted unsettled],
      %w[cancelled not_required], %w[cancelled unsettled], %w[reversed not_required]].freeze
    AWAITING = {"bank_posting_status" => "pending", "settlement_status" => "unsettled", "reconciliation_status" => "unreconciled"}.freeze
    LIFECYCLE_KEYS = AWAITING.keys.freeze

    module_function

    def presence(row)
      return "trashed" if row.deleted_at
      return "superseded" if row.superseded_by_id
      return "retired" if row.settled_into_id
      "live"
    end

    def live?(row) = presence(row) == "live"

    # What Recorder stores on an allocation so a reversal can put the entry back exactly (PWA-199).
    def snapshot(row) = LIFECYCLE_KEYS.index_with { |key| row.public_send(key) }

    # ---- presence ----------------------------------------------------------------------------------------------

    # Into the trash. Whatever depended on the row being live is released first-class here, so no caller can
    # forget it: settlements the entry received are reversed (their bank rows count again and are offered back on
    # restore), and receipt entries it had superseded count again.
    def trash!(row, actor: "user", at: Time.current)
      allow!(row, :trash)
      write(row, deleted_at: at)
      Settlements::Recorder.release_for_removal!(row, actor: actor, detach_evidence: false)
      ReceiptReconciler.new(row.user, actor: actor).release_superseded(row)
      row
    end

    # Out of the trash. A receipt entry whose receipt was matched to a bank row in the meantime is set aside for
    # that row at once; a bank row sets its receipts' entries aside again. Open settlement suggestions are offered again.
    def restore!(row, actor: "user")
      allow!(row, :restore)
      write(row, deleted_at: nil)
      reconciler = ReceiptReconciler.new(row.user, actor: actor)
      reconciler.resupersede(row)
      reconciler.supersede_matched(row)
      reoffer_suggestions!(row)
      row
    end

    # A receipt entry is set aside for the bank's row of the same purchase. An entry the bank has settled (or that
    # a bank row was retired into) must be released by the caller first: both would leave the ledger otherwise.
    def supersede!(entry, by:)
      allow!(entry, :supersede)
      refuse!(:receipt_only, :supersede, entry) unless entry.from_receipt?
      # A retired bank row is a valid target: it already stands for the purchase (as the evidence of the entry it
      # settled), so the receipt entry must still step aside or the purchase would count twice.
      refuse!(:target_invalid, :supersede, entry) if by.id == entry.id || by.user_id != entry.user_id || by.from_receipt? || by.deleted_at || by.superseded_by_id
      refuse!(:entry_settled, :supersede, entry) if settled?(entry)
      write(entry, superseded_by_id: by.id)
    end

    def unsupersede!(entry)
      allow!(entry, :unsupersede)
      write(entry, superseded_by_id: nil)
      reoffer_suggestions!(entry)
      entry
    end

    # A bank row becomes the settlement evidence of an entry: kept, no longer live. Only Settlements::Recorder calls this.
    def retire!(row, into:)
      allow!(row, :retire)
      refuse!(:not_bank_evidence, :retire, row) if row.manual?
      refuse!(:target_invalid, :retire, row) if into.id == row.id || into.user_id != row.user_id || !live?(into)
      refuse!(:row_settled, :retire, row) if settled?(row)
      write(row, settled_into_id: into.id, reconciliation_status: "reconciled")
    end

    def revive!(row)
      allow!(row, :revive)
      write(row, settled_into_id: nil)
    end

    # A row is about to be destroyed (statement removal, purge): whatever points at it is released, so nothing
    # stays set aside for a row that no longer exists.
    def before_destroy!(row)
      Transaction.where(user_id: row.user_id, superseded_by_id: row.id).find_each { |entry| unsupersede!(entry) }
      Settlements::Recorder.release_for_removal!(row)
      row
    end

    # ---- settlement --------------------------------------------------------------------------------------------

    # After an allocation was confirmed, or one of several was reversed (`reversal: true`). `complete`: nothing of
    # the original remains outstanding. A reversal only recomputes what is left, so it is allowed on a row that has
    # already left the ledger: trash! marks the row first and then reverses its settlements one by one, and every
    # reversal but the last leaves confirmed allocations behind.
    def settled!(row, amount:, currency:, on:, complete:, reversal: false)
      refuse!(:not_live, :settle, row) unless reversal || live?(row)
      refuse!(:cancelled, :settle, row) if row.bank_posting_status == "cancelled"
      write(row, settled_amount: amount, settled_currency: currency, settled_on: on,
        settlement_status: complete ? "settled" : "partially_settled", bank_posting_status: complete ? "posted" : "pending",
        reconciliation_status: "reconciled")
    end

    # The last confirmed allocation was reversed: the entry returns to the lifecycle it had before its first
    # settlement (`prior`, stored on the allocation), or to awaiting the bank when that was never recorded.
    def unsettled!(row, prior: nil)
      state = AWAITING.merge((prior || {}).slice(*LIFECYCLE_KEYS))
      state = AWAITING.dup unless UNSETTLED_PAIRS.include?(state.values_at("bank_posting_status", "settlement_status"))
      state["reconciliation_status"] = "unreconciled" unless state["reconciliation_status"] == "reconciled" && state["settlement_status"] == "not_required"
      write(row, settled_amount: nil, settled_currency: nil, settled_on: nil, **state.symbolize_keys)
      reoffer_suggestions!(row)
      row
    end

    # A person confirms the bank posted the entry exactly as entered.
    def post_as_entered!(row)
      refuse!(:not_live, :post_as_entered, row) unless live?(row)
      refuse!(:cancelled, :post_as_entered, row) if row.bank_posting_status == "cancelled"
      refuse!(:already_settled, :post_as_entered, row) unless row.pending_settlement? && !settled?(row)
      write(row, bank_posting_status: "posted", settlement_status: "not_required", reconciliation_status: "reconciled")
    end

    # Puts back the posting state recorded before a settlement (Financing::RepaymentReconciliation#unreconcile!).
    def restore_unsettled!(row, state)
      state = state.to_h.slice(*LIFECYCLE_KEYS)
      refuse!(:already_settled, :restore_unsettled, row) if settled?(row)
      refuse!(:invalid_state, :restore_unsettled, row) unless UNSETTLED_PAIRS.include?([state["bank_posting_status"] || row.bank_posting_status, state["settlement_status"] || row.settlement_status])
      write(row, **state.symbolize_keys) if state.any?
      row
    end

    # ---- reconciliation ----------------------------------------------------------------------------------------

    # A bank row was offered as this entry's settlement, or the last offer was withdrawn. Never downgrades a
    # reconciled row.
    def suggestion!(row, open:)
      return row if row.reconciliation_status == "reconciled"
      status = open ? "suggested" : "unreconciled"
      write(row, reconciliation_status: status) unless row.reconciliation_status == status
      row
    end

    # Evidence was attached to a live row (a receipt's original carried onto its bank row).
    def reconciled!(row, **facts)
      write(row, **facts, reconciliation_status: "reconciled")
    end

    def reoffer_suggestions!(row)
      return row unless live?(row) && row.reconciliation_status == "unreconciled"
      open = TransactionLink.where(user_id: row.user_id, link_type: "pending_to_posted", status: "suggested", from_transaction_id: row.id).exists?
      suggestion!(row, open: true) if open
      row
    end

    # ---- internals ---------------------------------------------------------------------------------------------

    def settled?(row)
      SettlementAllocation.joins(:settlement).merge(Settlement.confirmed).where(transaction_id: row.id).exists? ||
        Transaction.where(user_id: row.user_id, settled_into_id: row.id).exists?
    end

    # Leaving `superseded` or `retired` is decided by the pointer itself, not by the first presence state: a row
    # stored before this model may be both trashed and superseded (or retired), and the release paths (trash of the
    # superseding row, statement removal) must still clear the pointer that would otherwise dangle.
    def allow!(row, event)
      from, = PRESENCE_EVENTS.fetch(event)
      allowed = case event
      when :unsupersede then row.superseded_by_id.present?
      when :revive then row.settled_into_id.present?
      else presence(row) == from
      end
      refuse!(:invalid_transition, event, row) unless allowed
    end

    def refuse!(code, event, row)
      raise Refused.new(code, event: event, from: presence(row))
    end

    def write(row, **columns)
      # Callback-free on purpose, like the writes this module replaced. The Business journal is WS02's concern:
      # its Finance::JournalSource records update_columns on journal sources (docs/architecture/journal-consistency.md),
      # so no call belongs here. Until that lands these writes are no less tracked than before (they were
      # update_columns already).
      row.update_columns(columns.merge(updated_at: Time.current))
      row
    end
  end
end
