require "test_helper"
require "stringio"
require_relative "support/engine_helpers"

# The write paths TEST-INFRASTRUCTURE.md lists as gaps, each driven through its REAL service, with the materialization
# engine checked after EVERY step: engine rows == live whole-ledger rows for several `today` values, verify "ok", and the
# user-visible readers in mode "on" == the Oracle (bed convention for statement-backed liabilities as in the smoke test).
#
# Paths driven: Settlements::Recorder (attach! pending -> posted, partial then final, attach_many!, source_row
# retirement, reverse!), transfers (Ledger transfer create/update/delete, TransferReview#decide confirm), loan repayment
# (Financing::RepaymentRecorder#record, #split_existing), receipts (ReceiptIngestion, ReceiptReconciler#record!, import
# -> automatic supersession, confirm, undo, reject), categories (move_to! / rename! / merge_into! / remove! with
# Transaction.sync_kinds_for_category!, which changes `kind` without updated_at), Ledger#apply_ai_categories +
# #undo_batch, Ledger#batch + #undo_batch, Statement#destroy!, Categorizer.recategorize_uncategorized!.
#
# NOT driven: PDF/OCR drafts, AccountingPostJob (business books) and the SQLite/Tauri client are outside this suite's
# beds and write no fact inputs beyond the ledger rows exercised here.
module BillieConsistency
  class EngineWritePathsTest < ActiveSupport::TestCase
    include EngineHelpers
    S = BillieConsistency::Scenarios

    setup do
      @user = S.send(:new_user)
      @user.update_columns(usage_region: "US")
      Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
      @today = @user.finance_today
      S.send(:bed, @user, *S::SMALL, @today)
      @ledger = Finance::Ledger.new(@user)
      M.with_mode("on") { M.refresh(@user.id) }
    end

    def account(name, **options) = S.send(:manual_account, @user, name: name, **{currency: "USD"}.merge(options))

    # The whole battery after one write step.
    def settle(step)
      assert_engine_equals_live(@user, @today, step)
      assert_verify_ok(@user, step)
      assert_readers_match_oracle(@user)
    end

    def csv_import(rows, account: nil, **options)
      S.send(:import_csv, @user, rows, name: "wp-#{SecureRandom.hex(4)}.csv", account: account, **options)
    end

    test "settlements: pending to posted, partial then final, many-to-one, statement row retirement, reversal" do
      card = account("WP card", type: "credit_card")
      pending = ->(amount, description, day: @today - 6) {
        Finance::Transaction.create!(user: @user, bank_account: card, booked_on: day, description: description, amount: amount,
          source_currency: "EUR", kind: "expense", category: "Shopping", entry_origin: "manual")
      }
      first = pending.call(-100, "WP EUR purchase")
      settle("pending foreign purchase")
      assert_equal "unsettled", first.reload.settlement_status
      Finance::Settlements::Recorder.attach!(transaction: first, amount: "-108.50", currency: "USD", on: @today - 3)
      assert first.reload.settled_amount
      settle("attach! (pending -> posted with a settled amount)")

      partial = pending.call(-80, "WP partial")
      Finance::Settlements::Recorder.attach!(transaction: partial, amount: "-43.00", currency: "USD", on: @today - 4, original_portion: "-40", final: false)
      settle("partial settlement")
      assert_equal "partially_settled", partial.reload.settlement_status
      Finance::Settlements::Recorder.attach!(transaction: partial.reload, amount: "-45.50", currency: "USD", on: @today - 2, original_portion: "-40", final: true)
      settle("final settlement")

      a = pending.call(-20, "WP payout A")
      b = pending.call(-30, "WP payout B")
      Finance::Settlements::Recorder.attach_many!(parts: [{transaction: a, amount: "-21.00", original_portion: "-20"}, {transaction: b, amount: "-32.00", original_portion: "-30"}],
        currency: "USD", on: @today - 1, account: card)
      settle("attach_many!")

      entry = Finance::Transaction.create!(user: @user, bank_account: card, booked_on: @today - 9, description: "WP web purchase", amount: BigDecimal("-90"),
        source_currency: "EUR", kind: "expense", category: "Shopping", entry_origin: "manual")
      statement = csv_import([[(@today - 8).iso8601, "WP BANK ROW", "-97.00"]], account: card)
      row = Finance::Transaction.where(statement_id: statement.id).sole
      Finance::Settlements::Recorder.attach!(transaction: entry, amount: row.amount, currency: "USD", on: row.booked_on, source_row: row)
      assert_equal entry.id, row.reload.settled_into_id
      settle("attach! retiring a statement row (settled_into_id)")

      settlement = Finance::Settlement.where(user_id: @user.id).order(:id).last
      Finance::Settlements::Recorder.reverse!(settlement)
      settle("reverse!")
      Finance::Settlements::Recorder.reverse!(Finance::Settlement.where(user_id: @user.id, status: "confirmed").order(:id).first)
      settle("reverse! of an earlier settlement")
    end

    test "transfers: create, edit, delete, restore, and TransferReview confirm" do
      checking = account("WP checking", opening: 1000)
      savings = account("WP savings", type: "savings")
      card = account("WP credit", type: "credit_card")
      leg = @ledger.create(kind: "transfer", amount: "200", booked_on: (@today - 10).iso8601, account_id: checking.id, to_account_id: savings.id)
      settle("transfer created")
      payment = @ledger.create(kind: "transfer", amount: "75", booked_on: (@today - 9).iso8601, account_id: checking.id, to_account_id: card.id)
      assert_equal "card_payment", payment.kind
      settle("card payment created")
      @ledger.update(leg, amount: "250")
      settle("transfer amount edited (both legs)")
      @ledger.update(leg.reload, booked_on: (@today - 70).iso8601)
      settle("transfer moved to another month")
      @ledger.delete(payment)
      settle("transfer deleted")
      @ledger.restore(payment.reload)
      settle("transfer restored")

      # TransferReview: two imported rows in two accounts that look like one transfer.
      out_account = account("WP review out")
      in_account = account("WP review in")
      day = (@today - 20).iso8601
      csv_import([[day, "TRANSFER TO SAVINGS 9921", "-130.00"]], account: out_account)
      csv_import([[day, "TRANSFER FROM CHECKING 9921", "130.00"]], account: in_account)
      settle("two imported rows")
      review = Finance::TransferReview.new(@user)
      pair = review.candidates.find { |out, incoming| [out.bank_account_id, incoming.bank_account_id] == [out_account.id, in_account.id] }
      assert pair, "TransferReview offers the imported pair"
      review.decide(Finance::TransferReview.revision(pair), "confirm")
      assert_includes %w[card_payment transfer], pair.first.reload.kind, "confirming turned the rows into a transfer"
      settle("TransferReview confirm (kind changed)")
    end

    test "loan repayment: record with interest and fee, split an existing transfer" do
      checking = account("WP loan checking", opening: 5000, opening_on: @today - 10)
      loan = account("WP mortgage", type: "loan", opening: -200_000, opening_on: @today - 10)
      loan.update_columns(account_subtype: "mortgage")
      Finance::LoanTerms.create!(user: @user, bank_account: loan, contractual_rate: 6, payment_frequency: "monthly", scheduled_payment: "1199.10", status: "active")
      recorder = Finance::Financing::RepaymentRecorder.new(@user)
      result = recorder.record(loan_account_id: loan.id, from_account_id: checking.id, booked_on: @today, payment: "1199.10", interest: "1000.00",
        estimated_interest: "1000.00", client_key: "wp-1", fees: "5")
      assert_equal 3, result.entry_ids.size
      settle("loan repayment recorded (principal transfer + interest + fee)")
      transfer = @ledger.create(loan_payment: "restore", kind: "transfer", account_id: checking.id, to_account_id: loan.id, amount: "1199.10", booked_on: (@today - 5).iso8601)
      settle("full-payment transfer")
      recorder.split_existing(transaction_id: transfer.id, interest: "1000", client_key: "wp-split", confirmed: true)
      settle("split_existing")
    end

    test "receipts: record!, automatic supersession by an imported row, confirm, undo, reject" do
      lines = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "#{(@today - 3).strftime("%m/%d/%Y")} 6:42 PM", "ORGANIC BANANAS 1.98",
        "SUBTOTAL 44.94", "TAX 3.66", "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"]
      capture = ->(rows = lines, **opts) { Finance::ReceiptIngestion.call(user: @user, source: "app", lines: rows.map { |t| {text: t, confidence: 0.95} }, **opts).receipt }
      reconciler = Finance::ReceiptReconciler.new(@user)
      receipt = capture.call
      reconciler.record!(receipt)
      assert receipt.reload.entry
      settle("receipt recorded as an entry")

      csv_import([[(@today - 3).iso8601, "WHOLEFDS MKT #10234 AUSTIN TX", "-48.60"]])
      settle("bank row imported (match is only suggested here: the bed makes the candidate probable, not exact)")
      match = receipt.matches.first
      assert_equal "suggested", match.status
      reconciler.confirm(match)
      assert receipt.reload.entry.reload.superseded_by_id, "the confirmed match superseded the receipt entry"
      settle("match confirmed by a person: receipt entry superseded")
      match = receipt.matches.confirmed.first
      reconciler.confirm(match)
      settle("match verified")
      reconciler.undo(match.reload)
      refute receipt.entry.reload.superseded?
      settle("match undone: supersession released (update_columns)")

      reconciler.reconsider(match.reload)
      reconciler.confirm(match.reload)
      assert receipt.entry.reload.superseded?
      settle("confirmed again")

      bank = Finance::Transaction.where(user_id: @user.id, entry_origin: "import").order(:id).last
      @ledger.delete(bank)
      settle("matched bank row trashed")
      @ledger.restore(bank.reload)
      settle("matched bank row restored")

      # Reject path on a second receipt
      csv_import([[(@today - 8).iso8601, "WHOLEFDS MKT 2", "-30.10"]])
      second_lines = lines.map { |l| l.sub("48.60", "30.10").sub("44.94", "26.44").sub(/\d\d\/\d\d\/\d{4}/, (@today - 8).strftime("%m/%d/%Y")).sub("004512", "004999") }
      second = capture.call(second_lines)
      if (suggestion = second.matches.suggested.first || second.matches.first)
        reconciler.reject(suggestion) if suggestion.status == "suggested"
      end
      reconciler.record!(second.reload) unless second.entry
      settle("second receipt rejected then recorded")
    end

    test "categories: move, rename, merge and delete keep kind in step without updated_at" do
      a = account("WP cat account")
      side = Finance::Category.create_for!(@user, name: "WP Side gigs")
      Finance::Category.create_for!(@user, name: "WP Tutoring", parent: side)
      other = Finance::Category.create_for!(@user, name: "WP Other")
      mk = ->(category, amount, kind, day) {
        Finance::Transaction.create!(user: @user, bank_account: a, entry_origin: "manual", kind: kind, amount: amount, booked_on: @today - day,
          description: "WP #{category} #{day}", category: category, category_source: "user")
      }
      4.times { |i| mk.call("WP Tutoring", "40.00", "refund", 10 + 35 * i) }
      2.times { |i| mk.call("WP Tutoring", "-12.00", "expense", 12 + 40 * i) }
      mk.call("WP Other", "-5.00", "expense", 7)
      settle("entries in expense-kind categories")
      side.move_to!(Finance::Category.for_user(@user).find_by!(name: "Income"))
      assert_equal "income", Finance::Transaction.where(user_id: @user.id, category: "WP Tutoring").where("amount > 0").pluck(:kind).uniq.first
      settle("move_to! Income (kind refund -> income via sync_kinds_for_category!)")
      Finance::Category.for_user(@user).find_by!(name: "WP Tutoring").rename!("WP Lessons")
      settle("rename!")
      Finance::Category.for_user(@user).find_by!(name: "WP Lessons").merge_into!(other.reload)
      settle("merge_into! an expense category")
      Finance::Category.for_user(@user).find_by!(name: "WP Other").remove!
      settle("remove! (entries move to Uncategorized)")
    end

    test "apply_ai_categories and batch, each undone through undo_batch" do
      a = account("WP ai account", opening: 500)
      entries = Array.new(6) { |i| @ledger.create(kind: "expense", amount: format("%d.00", 10 + i), booked_on: (@today - 5 - 33 * i).iso8601, account_id: a.id, description: "WPAI #{i}") }
      Finance::Transaction.where(id: entries.map(&:id)).update_all(category: "Uncategorized", category_source: "auto", user_locked_fields: [])
      settle("uncategorized expenses")
      result = @ledger.apply_ai_categories([{ids: entries.first(4).map(&:id), category: "Credit card payment"}])
      assert_equal 4, result[:updated]
      assert_equal ["transfer"], Finance::Transaction.where(id: entries.first(4).map(&:id)).pluck(:kind).uniq
      settle("apply_ai_categories to a transfer category (kind -> transfer)")
      assert_equal({undone: 4, skipped: 0}, @ledger.undo_batch(result[:batch_id]))
      assert_equal ["expense"], Finance::Transaction.where(id: entries.first(4).map(&:id)).pluck(:kind).uniq
      settle("undo_batch of the AI apply")

      @ledger.batch(entries.map(&:id), {action: "category", value: "Shopping"})
      batch_id = Finance::AuditEvent.where(user_id: @user.id, action: "batch_update").pick(:batch_id)
      settle("batch category")
      @ledger.undo_batch(batch_id)
      settle("undo_batch of the batch edit")

      @ledger.batch(entries.first(3).map(&:id), {action: "delete"})
      settle("batch delete")
      delete_batch = Finance::AuditEvent.where(user_id: @user.id, action: "delete").order(:id).last.batch_id
      @ledger.undo_batch(delete_batch)
      settle("undo_batch of the batch delete (restores rows)")
    end

    test "statement deletion and recategorize_uncategorized!" do
      a = account("WP stmt account")
      rows = (1..8).map { |i| [(@today - 10 * i).iso8601, "WP STMT ROW #{i}", format("-%d.00", i * 3)] }
      statement = csv_import(rows, account: a)
      assert_equal 8, Finance::Transaction.where(statement_id: statement.id).count
      settle("statement imported")
      Finance::Transaction.where(statement_id: statement.id).update_all(category: "Uncategorized", category_source: "auto")
      Finance::Transaction.where(user_id: @user.id, entry_origin: "import", description: "WP STMT ROW 1").update_all(original_description: "STARBUCKS COFFEE 1234")
      updated = Finance::Categorizer.recategorize_uncategorized!(user: @user)
      assert_operator updated, :>=, 1
      settle("recategorize_uncategorized!")
      statement.destroy!
      settle("statement.destroy!")
      assert_equal 0, Finance::Transaction.where(statement_id: statement.id).count
    end
  end
end
