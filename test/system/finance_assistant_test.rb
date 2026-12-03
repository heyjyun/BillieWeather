require "application_system_test_case"

class FinanceAssistantSystemTest < ApplicationSystemTestCase
  test "a person edits and confirms a batch and closes the result" do
    person = create(:onboarded_user, usage_region: "US")
    login_as(person, scope: :user)
    visit finance_accounts_path(locale: "en")
    find("#accounts-table textarea.ba-input").set "A Chase credit card with $500 outstanding and an Alipay wallet"
    find("#accounts-table .ba-input-row button[type=submit]").click
    assert_selector "fieldset.ba-proposal", count: 2
    within(find("fieldset.ba-proposal", text: /Chase/i)) do
      fill_in "Account name", with: "My reviewed card"
    end
    assert_empty person.finance_bank_accounts
    click_button "Create 2 account(s)"
    assert_text "My reviewed card"
    # The shared accounts table (f682205) marks an account saved without a balance as "Balance not entered".
    assert_selector "tr", text: /Alipay.*Balance not entered/m
    within(".ba-card") do
      assert_text "2 account(s) created."
      find(".ba-done button.ba-link", text: "Close").click
      assert_no_selector ".ba-done"
    end
    visit finance_accounts_path(locale: "en")
    assert_text "My reviewed card"
    card = person.finance_bank_accounts.find_by!(custom_name: "My reviewed card")
    assert_equal(-500, card.balance)
    origins = person.finance_audit_events.find_by!(subject_type: "BankAccount", subject_id: card.id.to_s, action: "create").changes_data.fetch("origins")
    assert_equal ["edited", "text", "text"], origins.values_at("name", "currency", "amount")
  end
end
