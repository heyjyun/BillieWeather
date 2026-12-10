require "test_helper"
require_relative "../../../support/billie_method_stub"

# A Recorder refusal during the automatic settlement attach used to abort the whole statement import. Now that row's
# attach is undone (savepoint) and the pair is offered as a suggestion; every other row still imports and attaches.
class FinanceSettlementsReconcilerAutoAttachTest < ActiveSupport::TestCase
  include BillieMethodStub

  Recorder = Finance::Settlements::Recorder

  setup do
    @user = create(:user)
    @day = Date.new(2026, 11, 20)
    Finance::Fx::Store.new.save(Finance::Fx::Snapshot.new(base: "USD", rates: {"USD" => "1", "CNY" => "7.2"}, provider: "Fixture",
      effective_on: @day - 30, fetched_at: ((@day - 30).to_time.utc + 3600).iso8601), synchronized_at: Time.now.utc)
    @card = Finance::BankAccount.create!(user: @user, manual: true, name: "CMB Credit", currency: "CNY", account_type: "credit_card", opening_balance: 0)
  end

  def purchase(description, amount)
    Finance::Transaction.create!(user: @user, bank_account: @card, booked_on: @day, description: description, amount: amount,
      source_currency: "USD", kind: "expense", category: "Shopping", entry_origin: "manual")
  end

  def import_csv(rows)
    io = StringIO.new("Date,Description,Amount\n" + rows.map { |r| r.join(",") }.join("\n") + "\n")
    io.define_singleton_method(:original_filename) { "cmb.csv" }
    Finance::StatementImporter.new(user: @user, file: io, currency: "CNY", bank_account: @card).call
  end

  test "a refused automatic attach for one row becomes a suggestion and the import still commits" do
    amazon = purchase("AMAZON", -100)
    books = purchase("BOOKSHOP", -50)
    original = Recorder.method(:attach!)
    refuse = ->(**kwargs) {
      raise Recorder::Error, :source_row_used if kwargs[:transaction].id == amazon.id
      original.call(**kwargs)
    }
    statement = stub_method(Recorder, :attach!, refuse) do
      import_csv([["2026-11-23", "AMAZON", "-725.00"], ["2026-11-23", "BOOKSHOP", "-362.00"]])
    end
    rows = Finance::Transaction.where(statement_id: statement.id).index_by(&:description)
    assert_equal 2, rows.size, "both statement rows were imported"
    assert_nil rows.fetch("AMAZON").settled_into_id
    assert_equal "pending", amazon.reload.bank_posting_status
    refute Finance::Settlement.exists?(user_id: @user.id, source_transaction_id: rows.fetch("AMAZON").id)
    link = Finance::TransactionLink.find_by!(link_type: "pending_to_posted", from_transaction_id: amazon.id, to_transaction_id: rows.fetch("AMAZON").id)
    assert_equal "suggested", link.status
    assert_equal "suggested", amazon.reconciliation_status
    assert_equal books.id, rows.fetch("BOOKSHOP").reload.settled_into_id, "the other row still attaches automatically"
    assert_equal "settled", books.reload.settlement_status
  end

  test "errors other than a Recorder refusal still abort the import" do
    purchase("AMAZON", -100)
    stub_method(Recorder, :attach!, ->(**) { raise ArgumentError, "boom" }) do
      assert_raises(ArgumentError) { import_csv([["2026-11-23", "AMAZON", "-725.00"]]) }
    end
    assert_equal 0, Finance::Statement.where(user_id: @user.id).count
  end
end
