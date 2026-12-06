require "test_helper"

class BillieCommandReceivableEntityRunnerTest < ActiveSupport::TestCase
  test "exact invoice and customer identity follows the registered read for two synthetic books" do
    owners = %w[invoice_studio invoice_agency dv_recv_firm dv_recv_shop].index_with { create(:onboarded_user, usage_region: "US") }
    studio, agency, firm, shop = owners.values_at("invoice_studio", "invoice_agency", "dv_recv_firm", "dv_recv_shop")
    customers = {"studio_customer" => customer(studio, "North"), "studio_second" => customer(studio, "South"),
                 "agency_customer" => customer(agency, "North")}
    date = studio.finance_today
    invoices = {"studio_open" => invoice(customers["studio_customer"], date - 5, "INV-1"),
                "studio_paid" => invoice(customers["studio_customer"], date - 10, "INV-2"),
                "studio_future" => invoice(customers["studio_customer"], date + 5, "INV-3"),
                "agency_open" => invoice(customers["agency_customer"], date - 2, "INV-1")}
    invoices["studio_paid"].record_payment!(amount: 100, received_on: date - 1)
    # Two customers of one firm with near-identical names, and a same-named customer of another owner.
    customers.merge!("dv_firm_acme" => customer(firm, "Acme Corp"), "dv_firm_acme_corp" => customer(firm, "ACME Corporation"),
      "dv_firm_globex" => customer(firm, "Globex"), "dv_shop_acme" => customer(shop, "Acme Corp"))
    today = firm.finance_today
    invoices.merge!("dv_firm_acme_open" => invoice(customers["dv_firm_acme"], today - 20, "A-100"),
      "dv_firm_acme_overdue" => invoice(customers["dv_firm_acme"], today - 60, "A-090"),
      "dv_firm_acme_future" => invoice(customers["dv_firm_acme"], today + 3, "A-110"),
      "dv_firm_acme_corp_open" => invoice(customers["dv_firm_acme_corp"], today - 3, "A-101"),
      "dv_firm_globex_paid" => invoice(customers["dv_firm_globex"], today - 30, "G-1"),
      "dv_firm_globex_written_off" => invoice(customers["dv_firm_globex"], today - 200, "G-2"),
      "dv_shop_acme_open" => invoice(customers["dv_shop_acme"], shop.finance_today - 5, "A-100"))
    invoices["dv_firm_globex_paid"].record_payment!(amount: 100, received_on: today - 2)
    invoices["dv_firm_globex_written_off"].write_off!(on: today - 1, reason: "Customer closed")
    tools = owners.transform_values do |user|
      executor = Finance::SmartCommand::Executor.new(user: user, urls: {}, money: ->(v) { v.to_s }, category_label: ->(n) { n })
      Ai::Tools.new(user: user, executor: executor, read_only: true)
    end
    report = BillieCommand::Evals::ReceivableEntityRunner.run(tools_by_book: tools, invoices: invoices, customers: customers)
    assert_equal BillieCommand::Evals::ReceivableEntityRunner::ROOT.join("candidate.jsonl").each_line.count, report[:cases]
    assert_operator report[:cases], :>=, 22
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
