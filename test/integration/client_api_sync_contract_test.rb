require "test_helper"

# What a device's download relies on (docs/architecture/sync-contract.md): the endpoints in
# ClientApi::V1::FinanceController are a complete, ordered listing, deletion is visible as absence plus a new
# version, and every name the website accepts is one the device can store.
class ClientApiSyncContractTest < ActionDispatch::IntegrationTest
  PASSWORD = "a-long-test-password-1"
  FIXTURE = Rails.root.join("packages/finance-core/fixtures/statements/basic-amount.csv")

  setup do
    @user = create(:onboarded_user, email: "contract@example.com", password: PASSWORD, password_confirmation: PASSWORD, usage_region: "US")
    Finance::StatementImporter.new(user: @user, file: Rack::Test::UploadedFile.new(FIXTURE, "text/csv", original_filename: "basic-amount.csv"), currency: "USD").call
    post "/api/client/v1/session", params: {email: @user.email, password: PASSWORD}, as: :json
    @auth = {"Authorization" => "Bearer #{response.parsed_body["token"]}"}
  end

  def version
    get "/api/client/v1/finance", headers: @auth, as: :json
    response.parsed_body["version"]
  end

  def all_pages(limit)
    ids = []
    after = 0
    loop do
      get "/api/client/v1/finance/transactions", params: {after_id: after, limit: limit}, headers: @auth
      body = response.parsed_body
      page = body["transactions"].map { |row| row["id"] }
      assert page.all? { |id| id > after }, "a page never repeats or goes back"
      assert_equal page.sort, page
      ids.concat(page)
      break if body["next_after_id"].nil?
      # The device refuses a sequence whose cursor is not its last row (webSync.ts): absence must mean deleted.
      assert_equal page.last, body["next_after_id"]
      after = body["next_after_id"]
    end
    ids
  end

  test "the pages together are exactly the live statement rows, in id order, whatever the page size" do
    live = Finance::Transaction.where(user_id: @user.id, deleted_at: nil, superseded_by_id: nil).where.not(statement_id: nil).order(:id).pluck(:id)
    assert_equal 9, live.length
    [1, 2, 4, 9, 2000].each { |limit| assert_equal live, all_pages(limit) }
  end

  test "a row moved to the trash leaves the pages and changes the version, and comes back with a restore" do
    row = Finance::Transaction.where(user_id: @user.id).order(:id).second
    before = version
    Finance::Ledger.new(@user).delete(row)
    assert_not_equal before, (trashed = version)
    assert_not_includes all_pages(4), row.id
    Finance::Ledger.new(@user).restore(row.reload)
    assert_not_equal trashed, version
    assert_includes all_pages(4), row.id
  end

  test "the version is stable between requests when nothing changed" do
    assert_equal version, version
  end

  test "names the website accepts at their longest are served unchanged, so a device must be able to store 60 characters" do
    sixty = "N" * 60
    {Finance::Merchant => "merchants", Finance::Project => "projects", Finance::Tag => "tags"}.each do |model, key|
      record = model.create!(user: @user, name: sixty)
      assert_not model.new(user: @user, name: "N" * 61).valid?, "#{model} accepts more than 60 characters: update SQLite and schemaConstraintParity.test.ts"
      # The device matches names without regard to letter case; so does the website.
      assert_not model.new(user: @user, name: sixty.downcase).valid?
      get "/api/client/v1/finance/categories", headers: @auth, as: :json
      served = response.parsed_body[key].map { |item| item.slice("id", "name", "note", "archived") }
      assert_includes served, {"id" => record.id, "name" => sixty, "note" => nil, "archived" => false}
    end
  end

  test "deleting a tag removes it and its assignments from the download in one step" do
    tag = Finance::Tag.create!(user: @user, name: "Trip")
    row = Finance::Transaction.where(user_id: @user.id).order(:id).first
    Finance::TransactionTag.create!(transaction_id: row.id, tag_id: tag.id)
    before = version
    tag.destroy!
    assert_not_equal before, version
    get "/api/client/v1/finance/categories", headers: @auth, as: :json
    assert_empty response.parsed_body["tags"]
    get "/api/client/v1/finance/transactions", headers: @auth, as: :json
    assert response.parsed_body["transactions"].all? { |item| item["tag_ids"] == [] }
  end
end
