require "test_helper"

class BillieCommandReceivableEntityRunnerTest < ActiveSupport::TestCase
  test "exact invoice and customer identity follows the registered read for two synthetic books" do
    owners = %w[invoice_studio invoice_agency].index_with { create(:onboarded_user, usage_region: "US") }
    studio, agency = owners.values_at("invoice_studio", "invoice_agency")
    customers = {"studio_customer" => customer(studio, "North"), "studio_second" => customer(studio, "South"),
                 "agency_customer" => customer(agency, "North")}
    date = studio.finance_today
    invoices = {"studio_open" => invoice(customers["studio_customer"], date - 5, "INV-1"),
                "studio_paid" => invoice(customers["studio_customer"], date - 10, "INV-2"),
                "studio_future" => invoice(customers["studio_customer"], date + 5, "INV-3"),
                "agency_open" => invoice(customers["agency_customer"], date - 2, "INV-1")}
    invoices["studio_paid"].record_payment!(amount: 100, received_on: date - 1)
    tools = owners.transform_values do |user|
      executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(v) { v.to_s }, category_label: ->(n) { n })
      Ai::Tools.new(user: user, executor: executor, read_only: true)
    end
    report = BillieCommand::Evals::ReceivableEntityRunner.run(tools_by_book: tools, invoices: invoices, customers: customers)
    assert_equal 8, report[:cases]
    assert_empty report[:failures]
    assert_equal report[:cases], report[:correct]
    assert tools.values.all? { |tool| tool.proposals.empty? }
    paid = tools.fetch("invoice_studio").call("billie_receivables_risk", {"invoice_id" => invoices.fetch("studio_paid").id}).fetch(:data)
    assert_equal "paid", paid.dig(:matched_invoice, :classification)
    assert_equal "invoice", paid[:scope]
    refute paid.key?(:totals)
    assert_empty paid[:customers]
  end

  private

  def customer(user, name) = Finance::ReceivableCustomer.create!(user: user, name: name)

  def invoice(customer, issued_on, number)
    Finance::ReceivableInvoice.create!(user: customer.user, customer: customer, amount: 100, currency: "USD",
      issued_on: issued_on, due_on: issued_on + 7, number: number)
  end
end
