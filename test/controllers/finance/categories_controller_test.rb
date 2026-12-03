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
