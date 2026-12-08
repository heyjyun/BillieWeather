require "test_helper"

# The statement list and the Data page list render shared markup once instead of once per statement.
class StatementsHtmlSizeTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user: @user) { |profile| profile.currency = "USD" }
    @accounts = 3.times.map { |i| Finance::BankAccount.create!(user: @user, identity_key: i.to_s * 64, bank_name: "Bank#{i}", name: "Acct#{i}", last4: "100#{i}", kind: "cash") }
    sign_in @user
  end

  def statements(count, account: @accounts.first)
    count.times.map do |i|
      Finance::Statement.create!(user: @user, bank_account: account, filename: "s#{count}-#{i}.csv", currency: "USD", sha256: Digest::SHA256.hexdigest("#{count}-#{i}-#{account.id}"), transaction_count: 1)
    end
  end

  # Nokogiri's HTML5 parser keeps <template> content apart from the document, so parse it on its own.
  def template_content
    Nokogiri::HTML5.fragment(response.body[%r{<template id="bw-account-assignment-template">(.*?)</template>}m, 1])
  end

  test "statement page size does not grow with statements x accounts and options render once" do
    statements(2)
    get finance_statements_path
    small = response.body.bytesize
    statements(18, account: @accounts.last)
    get finance_statements_path
    big = response.body.bytesize
    assert_operator (big - small) / 18.0, :<, 2500, "per-row HTML must not carry the account list"
    assert_equal @accounts.size, template_content.css("option").count { |o| o["value"].to_s.match?(/\A\d+\z/) }
    assert_equal @accounts.size, response.body.scan(/<option value="\d+"/).size, "account options appear only in the shared template"
    assert_equal 0, css_select("tbody select").size
    assert_equal 20, css_select("tr details.bw-account-assignment").size
    assert_equal 1, css_select("template#bw-account-assignment-template").size
  end

  test "each row exposes the statement id and its current account for the assignment script" do
    statement = statements(1, account: @accounts.second).first
    get finance_statements_path
    assert_select "tr#statement-#{statement.id} details.bw-account-assignment[data-statement-id='#{statement.id}'][data-bank-account-id='#{@accounts.second.id}']"
    forms = template_content
    assert_equal 2, forms.css("form[action='/app/statements/__ID__']").size
    assert forms.at_css("select[name=bank_account_id][required]#statement___ID___bank_account_id")
    assert forms.at_css("label[for='statement___ID___bank_account_id']")
    assert forms.at_css("input[name='bank_account[last4]']#statement___ID___last4")
  end

  test "without JavaScript a row links to its own server-rendered forms with the current account selected" do
    statement = statements(2, account: @accounts.second).first
    get finance_statements_path
    assert_select "tr#statement-#{statement.id} noscript", /Change account/
    get finance_statements_path(assign: statement.id)
    assert_select "tr#statement-#{statement.id} details[open] form[action='#{finance_statement_path(statement)}'] select#statement_#{statement.id}_bank_account_id" do
      assert_select "option[selected][value='#{@accounts.second.id}']"
    end
    assert_select "tr#statement-#{statement.id} label[for='statement_#{statement.id}_bank_account_id']"
  end

  test "assigning an existing account and creating one from a row work with the same params" do
    statement = statements(1).first
    patch finance_statement_path(statement), params: {bank_account_id: @accounts.last.id}
    assert_redirected_to finance_statements_path(statement: statement.id, anchor: "statement-#{statement.id}")
    assert_equal @accounts.last, statement.reload.bank_account

    patch finance_statement_path(statement), params: {bank_account: {bank_name: "Fresh", name: "Everyday", last4: "9876", kind: "cash"}}
    assert_response :see_other
    assert_equal "9876", statement.reload.bank_account.last4
  end

  test "the Data page renders one delete form for all statements and a statement can still be deleted" do
    list = statements(5)
    get finance_settings_category_path("data")
    assert_response :success
    assert_equal 1, css_select("form#bw-db-delete-form").size
    assert_equal 5, css_select("button[form='bw-db-delete-form'][formaction]").size
    delete finance_statement_path(list.first), params: {return_to: "settings"}
    assert_response :see_other
    assert_nil Finance::Statement.find_by(id: list.first.id)
    assert_equal 4, @user.finance_statements.count
  end
end
