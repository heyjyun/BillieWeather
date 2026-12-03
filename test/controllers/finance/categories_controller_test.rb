require "test_helper"
require "tempfile"

# The JSON-only actions clients/universal/web/categories.tsx calls (the Categories page's React bundle):
# the filtered transaction list, the manual review queue, tag CRUD + bulk-apply. AI-backed actions
# (ai_preview/ai_apply) live in test/integration/finance_categories_test.rb instead, next to the
# existing "Categorize with AI" tests that already set up the Gemini Decisions fixture (`transport`).
#
# Transactions are created through Finance::StatementImporter (CSV import), the same path
# test/integration/finance_categories_test.rb uses, rather than `Finance::BankAccount.create!` directly:
# another session's in-progress, uncommitted work on institution linking (app/models/finance/
# bank_account.rb) makes direct BankAccount instantiation unreliable in this shared checkout right now
# (AGENTS.md: uncommitted changes from another session are not this session's to fix or depend on).
class Finance::CategoriesControllerTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    Finance::Category.create_for!(@user, name: "Pets")
    import(@user, <<~CSV, currency: "USD")
      Date,Description,Amount,Category
      2026-01-03,Paws Place,-9.00,Pets
      2026-01-04,To savings,-50.00,Transfers
      2026-01-20,Flibberjab Odd Item,-15.00,
    CSV
  end

  test "index as json returns the tree with ids and category rows" do
    sign_in @user
    get finance_categories_path(format: :json)
    assert_response :success
    body = response.parsed_body
    pets = body["tree"].flat_map { |n| [n] + n["children"] }.find { |n| n["name"] == "Pets" }
    assert pets, "Pets not found in tree json"
    refute_nil pets["id"]
    assert_includes body["category_rows"].map { |r| r["name"] }, "Pets"
    assert body.key?("accounts")
    assert body.key?("tags")
  end

  test "transactions filters by category subtree, type and account, and flags transfers correctly" do
    sign_in @user
    get finance_categories_transactions_path(category: "Pets"), as: :json
    assert_response :success
    assert_equal ["Paws Place"], response.parsed_body["rows"].map { |r| r["description"] }

    get finance_categories_transactions_path(type: "transfer"), as: :json
    assert_equal ["To savings"], response.parsed_body["rows"].map { |r| r["description"] }
    assert response.parsed_body["rows"].first["is_transfer"]

    # A CSV-imported row links its account via `statement.bank_account`, which the test fixtures here
    # (an unlinked StatementImporter run, no AccountCapture step) never populate — `scope_for_accounts`'s
    # OR-with-statement_id SQL is still exercised and must not error, and a made-up id must match nothing.
    get finance_categories_transactions_path(account_id: ["999999999"]), as: :json
    assert_response :success
    assert_empty response.parsed_body["rows"]
  end

  test "review_queue lists only automatic Uncategorized rows and accept_review saves the chosen category" do
    sign_in @user
    automatic = @user.finance_transactions.find_by!(description: "Flibberjab Odd Item")

    get finance_categories_review_path
    assert_response :success
    ids = response.parsed_body["rows"].map { |r| r["id"] }
    assert_equal [automatic.id.to_s], ids
    assert_equal "out", response.parsed_body["rows"].first["direction"]

    post finance_accept_categories_review_path(automatic), params: {category: "Pets"}
    assert_response :success
    assert_equal "Pets", automatic.reload.category

    get finance_categories_review_path
    assert_empty response.parsed_body["rows"]
  end

  test "accept_review refuses a category that does not exist" do
    sign_in @user
    row = @user.finance_transactions.find_by!(description: "Flibberjab Odd Item")
    post finance_accept_categories_review_path(row), params: {category: "Not real at all"}
    assert_response :unprocessable_entity
    assert_equal "Uncategorized", row.reload.category
  end

  test "review_feedback dismiss hides a row durably (across the same session, not just one visit) with no learning signal" do
    sign_in @user
    row = @user.finance_transactions.find_by!(description: "Flibberjab Odd Item")

    post finance_categories_review_feedback_path(row), params: {outcome: "dismiss"}
    assert_response :success
    assert_equal "dismissed", response.parsed_body["state"]["categories_review:#{row.id}"]["status"]

    get finance_categories_review_path
    assert_empty response.parsed_body["rows"]
    assert_equal 0, response.parsed_body["total_count"]
    assert_equal "Uncategorized", row.reload.category, "Dismiss never writes a category"
  end

  test "review_feedback later hides a row only until it elapses, and is not a learning signal either" do
    sign_in @user
    row = @user.finance_transactions.find_by!(description: "Flibberjab Odd Item")

    travel_to Time.zone.local(2026, 2, 1, 12) do
      post finance_categories_review_feedback_path(row), params: {outcome: "later"}
      assert_response :success
      assert_equal "deferred", response.parsed_body["state"]["categories_review:#{row.id}"]["status"]

      get finance_categories_review_path
      assert_empty response.parsed_body["rows"]
    end

    travel_to Time.zone.local(2026, 2, 3, 12) do
      get finance_categories_review_path
      assert_equal [row.id.to_s], response.parsed_body["rows"].map { |r| r["id"] }
      assert_equal 1, response.parsed_body["total_count"]
    end
  end

  test "review_feedback refuses an outcome other than dismiss/later/reject" do
    sign_in @user
    row = @user.finance_transactions.find_by!(description: "Flibberjab Odd Item")
    post finance_categories_review_feedback_path(row), params: {outcome: "nonsense"}
    assert_response :unprocessable_entity
    assert_nil Finance::Profile.find_by(user: @user)&.assistant_state&.dig("categories_review:#{row.id}")
  end

  test "the header badge (page_json's review_count) matches what the review queue actually shows once rows are dismissed" do
    sign_in @user
    row = @user.finance_transactions.find_by!(description: "Flibberjab Odd Item")
    get finance_categories_path(format: :json)
    assert_equal 1, response.parsed_body["review_count"]

    post finance_categories_review_feedback_path(row), params: {outcome: "dismiss"}
    assert_response :success

    get finance_categories_path(format: :json)
    assert_equal 0, response.parsed_body["review_count"]
  end

  test "review_queue surfaces a live, deterministic suggested_category once a rule exists for the merchant (no AI call), and reject deletes that rule, a real negative learning signal, and hides the row" do
    sign_in @user
    import(@user, <<~CSV, currency: "USD")
      Date,Description,Amount,Category
      2026-01-05,Zorblax Atelier,-12.00,
    CSV
    zorblax = @user.finance_transactions.find_by!(description: "Zorblax Atelier")
    assert_equal "Uncategorized", zorblax.category

    get finance_categories_review_path
    before = response.parsed_body["rows"].find { |r| r["id"] == zorblax.id.to_s }
    assert_nil before["suggested_category"], "no rule exists yet, so no suggestion is fabricated"

    # Simulating "the person corrected a different Zorblax Atelier transaction, with remember checked"
    # earlier — without using MerchantRule.remember! here, which would also backfill (and thus
    # immediately categorize) this very transaction, defeating the review-queue scenario being tested.
    Finance::MerchantRule.create!(user: @user, merchant_key: Finance::Categorizer.merchant_key("Zorblax Atelier"), income: false, category: "Pets")

    get finance_categories_review_path
    row = response.parsed_body["rows"].find { |r| r["id"] == zorblax.id.to_s }
    assert_equal "Pets", row["suggested_category"]
    assert_equal "Uncategorized", zorblax.reload.category, "a suggestion is never silently applied"

    post finance_categories_review_feedback_path(zorblax), params: {outcome: "reject"}
    assert_response :success
    refute Finance::MerchantRule.exists?(user_id: @user.id, merchant_key: "zorblax atelier"), "Reject is a real negative signal: the rule behind the wrong suggestion is gone"

    get finance_categories_review_path
    assert_nil response.parsed_body["rows"].find { |r| r["id"] == zorblax.id.to_s }
  end

  test "reject never treats a Dismiss as a negative learning signal: dismissing the same row leaves its merchant rule untouched" do
    sign_in @user
    import(@user, <<~CSV, currency: "USD")
      Date,Description,Amount,Category
      2026-01-06,Quuxling Supply,-8.00,
    CSV
    quuxling = @user.finance_transactions.find_by!(description: "Quuxling Supply")
    Finance::MerchantRule.create!(user: @user, merchant_key: Finance::Categorizer.merchant_key("Quuxling Supply"), income: false, category: "Pets")

    post finance_categories_review_feedback_path(quuxling), params: {outcome: "dismiss"}
    assert_response :success
    assert Finance::MerchantRule.exists?(user_id: @user.id, merchant_key: "quuxling supply"), "Dismiss must never delete or revoke anything"
  end

  test "tag create, rename, destroy and bulk apply_tag" do
    sign_in @user
    pet = @user.finance_transactions.find_by!(description: "Paws Place")
    other = @user.finance_transactions.find_by!(description: "To savings")

    assert_difference "@user.finance_tags.count", 1 do
      post finance_categories_create_tag_path, params: {name: "Trip"}
    end
    assert_response :created
    tag_id = response.parsed_body["id"]

    patch finance_categories_rename_tag_path(tag_id), params: {name: "Vacation"}
    assert_response :success
    assert_equal "Vacation", @user.finance_tags.find(tag_id).name

    post finance_categories_apply_tag_path(tag_id), params: {transaction_ids: [pet.id, other.id]}
    assert_response :success
    assert_equal 2, response.parsed_body["applied"]
    assert_equal [tag_id.to_s], pet.reload.tags.map { |t| t.id.to_s }

    delete finance_categories_destroy_tag_path(tag_id)
    assert_response :success
    refute Finance::Tag.exists?(tag_id)
  end

  test "another person's tag cannot be renamed" do
    sign_in @user
    other_user = create(:onboarded_user)
    other_tag = Finance::Tag.create!(user_id: other_user.id, name: "Not Yours")
    patch finance_categories_rename_tag_path(other_tag), params: {name: "Mine Now"}
    assert_response :not_found
  end

  # A separate test (not a second request after the rename test's 404 above): rendering that generic
  # Rails error page clears the integration test session, which would otherwise make a *second* request
  # in the same test look like "not signed in" (401) rather than "not this person's tag" (404) — a
  # pre-existing Devise/error-page interaction, not something this pass introduced or should paper over.
  test "another person's tag cannot be destroyed" do
    sign_in @user
    other_user = create(:onboarded_user)
    other_tag = Finance::Tag.create!(user_id: other_user.id, name: "Not Yours")
    delete finance_categories_destroy_tag_path(other_tag)
    assert_response :not_found
  end

  private

  def import(user, text, currency: "USD")
    Tempfile.create(["categories", ".csv"]) do |file|
      file.write(text)
      file.rewind
      Finance::StatementImporter.new(user: user, file: Rack::Test::UploadedFile.new(file.path, "text/csv", original_filename: "categories.csv"), currency: currency).call
    end
  end
end
