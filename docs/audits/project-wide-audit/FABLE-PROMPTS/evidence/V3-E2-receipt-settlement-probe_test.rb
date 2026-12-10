require "test_helper"
require "stringio"

class V3E2ProbeTest < ActiveSupport::TestCase
  LINES = ["WHOLE FOODS MARKET", "2525 Lamar Blvd", "Austin, TX 78705", "11/16/2026 6:42 PM", "ORGANIC BANANAS 1.98", "SUBTOTAL 44.94", "TAX 3.66",
    "TOTAL 48.60", "VISA **** 4821 48.60", "TRANS# 004512"].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |p| p.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "Synthetic card", account_type: "credit_card", currency: "USD", last4: "4821")
    body = "Date,Description,Amount\n2026-11-18,SYNTH FX POSTING,-50.00\n2026-11-19,SYNTH OTHER SHOP,-12.00\n"
    stream = StringIO.new(body)
    stream.define_singleton_method(:original_filename) { "bank.csv" }
    Finance::StatementImporter.new(user: @user, file: stream, currency: "USD").call
    @user.finance_transactions.update_all(bank_account_id: @card.id)
    @s = @user.finance_transactions.find_by!(description: "SYNTH FX POSTING")
    @b = @user.finance_transactions.find_by!(description: "SYNTH OTHER SHOP")
    @receipt = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: LINES.map { |t| {text: t, confidence: 0.95} }).receipt
    @rec = Finance::ReceiptReconciler.new(@user)
    @rec.record!(@receipt)
    @e = @receipt.reload.entry
  end

  def pending_ids = Finance::Settlements::DeviceReview.new(@user).send(:pending).pluck(:id)
  def spending = -Finance::Transaction.included.where(user_id: @user.id, kind: %w[expense refund]).sum(:amount)

  test "normal flow: receipt entry is not pending" do
    puts "E2a entry account=#{@e.bank_account_id == @card.id} source_currency=#{@e.source_currency} posting=#{@e.bank_posting_status} settlement=#{@e.settlement_status} in_device_review_pending=#{pending_ids.include?(@e.id)}"
    # a receipt on a EUR account in a USD book
    eur = Finance::BankAccount.create!(user: @user, manual: true, name: "EUR card", account_type: "credit_card", currency: "EUR", last4: "9999")
    r2 = Finance::ReceiptIngestion.call(user: @user, source: "app", lines: (LINES - ["VISA **** 4821 48.60"] + ["VISA **** 9999 48.60", "TRANS# 7777"]).map { |t| {text: t, confidence: 0.95} }).receipt
    begin
      @rec.record!(r2)
      e2 = r2.reload.entry
      puts "E2a eur-account receipt entry account_currency=#{e2&.bank_account&.currency} source_currency=#{e2&.source_currency} settlement=#{e2&.settlement_status} pending=#{pending_ids.include?(e2&.id)}"
    rescue => ex
      puts "E2a eur record! raised #{ex.class}: #{ex.message}"
    end
  end

  test "forced pending: settlement + supersede loses the purchase" do
    @e.update_columns(bank_posting_status: "pending", settlement_status: "unsettled", original_currency: "EUR", original_amount: BigDecimal("-45"))
    puts "E2b before: spending=#{spending.to_s('F')} in_pending=#{pending_ids.include?(@e.id)}"
    review = Finance::Settlements::DeviceReview.new(@user)
    rev = ->(r) { review.send(:revision, r.reload) }
    review.apply!({decision: "record", id: @e.id.to_s, revision: rev.(@e), amount: "-50.00", currency: "USD", on: @s.booked_on.iso8601,
      source: @s.id.to_s, source_revision: rev.(@s)}.with_indifferent_access)
    puts "E2b after settle: S.settled_into=#{@s.reload.settled_into_id == @e.id} E.status=#{@e.reload.settlement_status} spending=#{spending.to_s('F')}"
    @rec.link_manually(@receipt, @b)
    @e.reload; @s.reload
    live = Finance::Transaction.live.where(user_id: @user.id).pluck(:id)
    st = Finance::Settlement.joins(:allocations).where(finance_settlement_allocations: {transaction_id: @e.id}).first rescue nil
    puts "E2b after link: E.superseded_by_B=#{@e.superseded_by_id == @b.id} S.settled_into_E=#{@s.settled_into_id == @e.id} live_E=#{live.include?(@e.id)} live_S=#{live.include?(@s.id)} live_B=#{live.include?(@b.id)} settlement_statuses=#{Finance::SettlementAllocation.where(transaction_id: @e.id).includes(:settlement).map { |a| a.settlement.status }.inspect} spending=#{spending.to_s('F')}"
  end
end
