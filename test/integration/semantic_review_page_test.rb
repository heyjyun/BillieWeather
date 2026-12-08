require "test_helper"

# SEM-3/6/7: the semantic review page is hidden until semv3_review_queue is on, then lists computed reasons and offers
# person-confirmed reimbursement links with undo. Synthetic data only.
class SemanticReviewPageTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  FLAGS = %w[BILLIE_SEMV3_REVIEW_QUEUE BILLIE_SEMV3_REIMBURSEMENT_LINKS].freeze

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    sign_in @user
    patch finance_mode_path, params: {mode: "manual"}
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    @account = @user.finance_bank_accounts.create!(manual: true, name: "Checking", account_type: "checking", currency: "USD", opening_balance: 0, opening_balance_on: @user.finance_today - 90)
  end

  teardown { FLAGS.each { |name| ENV.delete(name) } }

  def statement_for(user, account) = ((@statements ||= {})[[user.id, account.id]] ||= Finance::Statement.create!(user: user, bank_account: account, filename: "s.csv", currency: "USD", sha256: SecureRandom.hex(32), transaction_count: 1))

  def entry(description, amount, days_ago: 0, category: "Uncategorized")
    Finance::Transaction.create!(user: @user, bank_account: @account, statement: statement_for(@user, @account), entry_origin: "import", kind: amount.negative? ? "expense" : "income", booked_on: @user.finance_today - days_ago,
      original_description: description, description: description, amount: amount, category: category)
  end

  test "flag off: the page and its actions do not exist, and no tab is shown" do
    get finance_review_semantic_path
    assert_response :not_found
    get finance_review_income_path
    assert_select "#review-tabs a", text: I18n.t("billie.ledger.semantic.tab"), count: 0
    refund = entry("EXPENSIFY REIMB", 85)
    post finance_link_reimbursement_path(refund, expense_id: 1)
    assert_response :not_found
  end

  test "flag on: reasons are listed, a reimbursement is linked and the link undone" do
    ENV["BILLIE_SEMV3_REVIEW_QUEUE"] = "1"
    ENV["BILLIE_SEMV3_REIMBURSEMENT_LINKS"] = "1"
    hotel = entry("HILTON HOTEL", -85, days_ago: 5, category: "Travel")
    refund = entry("EXPENSIFY REIMB", 85)
    get finance_review_income_path
    assert_select "#review-tabs a", text: I18n.t("billie.ledger.semantic.tab")
    get finance_review_semantic_path
    assert_response :success
    assert_select "#semantic-review tbody tr", 1
    assert_match I18n.t("billie.ledger.semantic.reasons.reimbursement_unlinked"), response.body
    assert_match "HILTON HOTEL", response.body

    post finance_link_reimbursement_path(refund, expense_id: hotel.id)
    assert_redirected_to finance_review_semantic_path
    assert_equal ["refund", "Travel"], [refund.reload.kind, refund.category]
    follow_redirect!
    assert_select "#linked-reimbursements"
    delete finance_unlink_reimbursement_path(refund)
    assert_equal "income", refund.reload.kind
  end
end
