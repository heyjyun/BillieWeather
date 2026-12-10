module Finance
  module Financing
    # Reconciles a loan repayment recorded through the Financing Engine (principal transfer + interest / fee / escrow
    # expenses on the paying account) with the ONE bank statement row that later shows the whole payment, so the money
    # leaves the paying account once. It reuses the ledger's settlement mechanism (Finance::Settlements::Recorder
    # .attach_many!: one bank posting settles several entries; the statement row is retired, kept for audit, not live),
    # never a parallel matching engine. Always after the person's confirmation; reversible.
    #
    # A candidate row: live, imported (origin import / upload), on the paying account, same currency, signed amount equal
    # to -(the repayment's total), dated within WINDOW days, not already the evidence of another settlement, not one of
    # the repayment's own entries. Exactly-equal amounts only: a different amount is a different payment (or a fee the
    # bank added) and is never matched by guess.
    class RepaymentReconciliation
      WINDOW = 5
      SUBJECT = RepaymentRecorder::SUBJECT

      Candidate = Data.define(:event, :row, :entries)

      def initialize(user)
        @user = user
      end

      # Repayment events of `loan` (not undone, not reconciled yet) that have exactly one matching bank row.
      def candidates(loan)
        events(loan).filter_map do |event|
          entries = paying_entries(event)
          next if entries.empty? || reconciled?(entries)
          rows = matching_rows(event, entries)
          rows.one? ? Candidate.new(event: event, row: rows.first, entries: entries) : nil
        end
      end

      def reconciled?(entries) = SettlementAllocation.joins(:settlement).merge(Settlement.confirmed).where(transaction_id: entries.map(&:id)).exists?

      def reconcile!(event_id:, row_id:, confirmed:, actor: "user")
        raise RepaymentRecorder::Invalid, "confirm_required" unless confirmed
        User.find(@user.id).with_lock do
          event = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: "create").find_by(id: event_id)
          raise RepaymentRecorder::Invalid, "not_found" unless event
          entries = paying_entries(event)
          raise RepaymentRecorder::Invalid, "already_reconciled" if reconciled?(entries)
          row = matching_rows(event, entries).find { |candidate| candidate.id.to_s == row_id.to_s }
          raise RepaymentRecorder::Invalid, "bank_row_invalid" unless row
          account = row.bank_account
          # The entries' own posting state before settlement (a manual entry is posted as entered): restored exactly by
          # #unreconcile!, because a generic settlement reversal leaves an entry pending (not counted in balances).
          statuses = entries.to_h { |entry|
            [entry.id.to_s, {"bank_posting_status" => entry.bank_posting_status, "settlement_status" => entry.settlement_status,
                             "reconciliation_status" => entry.reconciliation_status}]
          }
          settlement = Settlements::Recorder.attach_many!(parts: entries.map { |entry| {transaction: entry, amount: entry.amount.to_d} },
            currency: account.currency, on: row.booked_on, account: account, source_row: row, decided_by: "user", actor: actor)
          AuditEvent.record!(user: @user, action: "link", subject: [SUBJECT, event.subject_id], actor: actor, batch_id: event.batch_id,
            summary: event.summary, changes: {"repayment_event_id" => event.id, "bank_row_id" => row.id, "settlement" => settlement.uuid},
            undo: {"reverse_settlement" => settlement.uuid, "statuses" => statuses})
          settlement
        end
      rescue Settlements::Recorder::Error => error
        raise RepaymentRecorder::Invalid, "settlement_#{error.code}"
      end

      def unreconcile!(event_id:, actor: "user")
        User.find(@user.id).with_lock do
          event = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: "create").find_by(id: event_id)
          raise RepaymentRecorder::Invalid, "not_found" unless event
          ids = paying_entries(event).map(&:id)
          settlements = Settlement.confirmed.where(user_id: @user.id, id: SettlementAllocation.where(transaction_id: ids).select(:settlement_id))
          raise RepaymentRecorder::Invalid, "not_reconciled" unless settlements.exists?
          link = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: "link", batch_id: event.batch_id).newest_first.first
          statuses = (link&.undo_data.is_a?(Hash) && link.undo_data["statuses"].is_a?(Hash)) ? link.undo_data["statuses"] : {}
          settlements.find_each { |settlement| Settlements::Recorder.reverse!(settlement, actor: actor) }
          statuses.each do |id, columns|
            # reverse! already put back the state each allocation remembered (PWA-199); the stored statuses only matter
            # for allocations made before that memory existed. An entry another settlement still holds keeps the state
            # reverse! computed (the choke point refuses to overwrite it), instead of failing the whole unlink.
            Transaction.where(user_id: @user.id, id: id).find_each do |entry|
              Lifecycle.restore_unsettled!(entry, columns)
            rescue Lifecycle::Refused
              next
            end
          end
          AuditEvent.record!(user: @user, action: "unlink", subject: [SUBJECT, event.subject_id], actor: actor, batch_id: event.batch_id,
            summary: event.summary, changes: {"repayment_event_id" => event.id})
        end
        true
      end

      # Id of the bank row a reconciled repayment is settled against, or nil.
      def bank_row_for(event)
        ids = paying_entries(event).map(&:id)
        Settlement.confirmed.where(user_id: @user.id, id: SettlementAllocation.where(transaction_id: ids).select(:settlement_id))
          .where.not(source_transaction_id: nil).pick(:source_transaction_id)
      end

      # The repayment's live entries on the paying account (the principal transfer's outflow leg and the expenses).
      def paying_entries(event)
        data = event.changes_data.is_a?(Hash) ? (event.changes_data["after"] || {}) : {}
        from_id = data["from_account_id"]
        ids = Array(event.undo_data&.dig("entry_ids"))
        Transaction.live.where(user_id: @user.id, id: ids, bank_account_id: from_id).order(:id).to_a
      end

      private

      def events(loan)
        undone = AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, action: "delete").pluck(:undo_data)
          .filter_map { |data| data.is_a?(Hash) ? data["undone_event_id"] : nil }.to_set
        AuditEvent.where(user_id: @user.id, subject_type: SUBJECT, subject_id: loan.id.to_s, action: "create").newest_first.limit(50)
          .reject { |event| undone.include?(event.id) }
      end

      def matching_rows(event, entries)
        account = entries.first.bank_account
        total = entries.sum { |entry| entry.amount.to_d }
        on = begin
          Date.iso8601(event.changes_data.dig("after", "booked_on").to_s)
        rescue
          entries.first.booked_on
        end
        used = Settlement.confirmed.where(user_id: @user.id).where.not(source_transaction_id: nil).select(:source_transaction_id)
        Transaction.live.where(user_id: @user.id, bank_account_id: account.id, entry_origin: %w[import upload], amount: total)
          .where(booked_on: (on - WINDOW)..(on + WINDOW)).where.not(id: entries.map(&:id)).where.not(id: used).order(:booked_on, :id).to_a
      end
    end
  end
end
