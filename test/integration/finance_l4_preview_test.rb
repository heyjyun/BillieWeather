require "test_helper"
require "tempfile"
require_relative "../support/billie_method_stub"

# L4 in the Categories "AI Suggestions" preview/apply flow (ADR-008, BILLIE_NLP_L4). Every model answer is MOCKED:
# Ai::Gateway.complete is stubbed, no provider is contacted. Synthetic rows only.
class FinanceL4PreviewTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar
  include BillieMethodStub

  CSV_TEXT = <<~CSV
    Date,Description,Amount
    2026-01-03,QWERTY STUDIO 22,-80.00
    2026-01-04,QWERTY STUDIO 91,-15.00
    2026-01-05,ZORBLAX PET SUPPLY 4421,-42.10
    2026-01-07,VENMO PAYMENT JOHN,-20.00
    2026-01-08,CHECK 1042,-100.00
  CSV

  setup do
    @user = create(:onboarded_user, :with_managed_ai_consent, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    Finance::Profile.where(user_id: @user.id).update_all(currency: "USD")
    Tempfile.create(["l4", ".csv"]) do |file|
      file.write(CSV_TEXT)
      file.rewind
      Finance::StatementImporter.new(user: @user, file: Rack::Test::UploadedFile.new(file.path, "text/csv", original_filename: "l4.csv"), currency: "USD").call
    end
    Finance::Transaction.where(user_id: @user.id).update_all(category: "Uncategorized", category_source: "auto")
    @tree = Finance::CategoryTree.new(@user)
    @shopping = @tree.path(@tree.name_for_key("shopping"))
    Rails.cache.clear
    sign_in @user
  end

  def with_flag(value = "1")
    previous = ENV["BILLIE_NLP_L4"]
    value ? ENV["BILLIE_NLP_L4"] = value : ENV.delete("BILLIE_NLP_L4")
    yield
  ensure
    previous ? ENV["BILLIE_NLP_L4"] = previous : ENV.delete("BILLIE_NLP_L4")
  end

  def mocked(text_for = nil, requests = [])
    lambda do |user:, request:, **|
      requests << request
      items = JSON.parse(request.messages.sole[:content])["items"]
      assignments = items.filter_map { |item| item["text"].match?(/QWERTY/) && {key: item["key"], category: @shopping} }
      text = text_for || JSON.generate(assignments: assignments, proposals: [])
      Ai::Gateway::Result.new(response: Ai::Response.new(text: text, provider: "gemini_decisions"), target: nil, usage_event_ids: [])
    end
  end

  def preview(gateway, consent: "1")
    with_flag do
      stub_method(Finance::AiCategorizer, :available?, true) do
        stub_method(Ai::Gateway, :complete, gateway) { post finance_categories_ai_preview_path, params: {consent: consent}, as: :json }
      end
    end
  end

  def description_category(pattern) = @user.finance_transactions.where("description ILIKE ?", pattern).distinct.pluck(:category)

  test "MOCKED: L4 proposals appear in the preview, write nothing, and apply through the audited undoable path" do
    requests = []
    preview(mocked(nil, requests))
    assert_response :success
    body = response.parsed_body
    assert body["l4"]
    assert_equal ["QWERTY STUDIO"], body["rows"].map { |row| row["text"] }
    # Decided lines (person-to-person payment, check) are never sent.
    sent = requests.flat_map { |request| JSON.parse(request.messages.sole[:content])["items"].map { |item| item["text"] } }
    refute(sent.any? { |text| text =~ /venmo|check/i })
    assert_equal ["Uncategorized"], description_category("qwerty%")

    row = body["rows"].first
    with_flag do
      post finance_categories_ai_apply_path, params: {l4: "1", assignments: [{ids: row["ids"], category: row["category"], model: row["model"], usage_event_id: row["usage_event_id"]}]}, as: :json
    end
    assert_response :success
    assert_equal 2, response.parsed_body["updated"]
    assert_equal [[@tree.name_for_key("shopping"), "ai", "gemini_decisions+nlp-l4.v1"]],
      @user.finance_transactions.where("description ILIKE 'qwerty%'").distinct.pluck(:category, :category_source, :category_model)
    batch_id = response.parsed_body["batch_id"]
    assert_equal 2, Finance::AuditEvent.where(user_id: @user.id, batch_id: batch_id, actor: "ai", action: "ai_apply").count
  end

  test "flag off: the preview is the existing AI categorizer and L4 is never called" do
    with_flag(nil) do
      stub_method(Finance::AiCategorizer, :available?, true) do
        stub_method(Ai::Gateway, :complete, mocked) do
          stub_method(Finance::Nlp::L4Adapter, :new, ->(**) { flunk "L4 constructed while off" }) do
            post finance_categories_ai_preview_path, params: {consent: "1"}, as: :json
          end
        end
      end
    end
    refute response.parsed_body["l4"]
  end

  test "L4 apply never touches a locked row" do
    Finance::Category.create_for!(@user, name: "Pets")
    locked = @user.finance_transactions.find_by!("description ILIKE 'zorblax pet supply 4421'")
    patch finance_transaction_path(locked), params: {finance_transaction: {category: "Pets"}}
    preview(mocked)
    row = response.parsed_body["rows"].sole
    assert_equal "QWERTY STUDIO", row["text"]
    assert_equal "Pets", locked.reload.category
    refute_includes row["ids"], locked.id.to_s
    with_flag { post finance_categories_ai_apply_path, params: {l4: "1", assignments: [{ids: [locked.id], category: @shopping, model: "x+nlp-l4.v1"}]}, as: :json }
    assert_response :unprocessable_entity
    assert_equal "Pets", locked.reload.category
  end

  test "MOCKED failures leave every line Uncategorized: gateway down, kill switch, budget, invalid output, consent" do
    {unavailable: :unavailable, blocked_by_policy: :blocked_by_policy, quota: :quota, limit_reached: :limit_reached}.each do |code, expected|
      User.where(id: @user.id).update_all(finance_ai_categorized_at: nil)
      preview(->(**) { raise Ai::Error, code })
      assert_response :unprocessable_entity, code.to_s
      assert_equal expected.to_s, response.parsed_body["error"]
      assert_empty response.parsed_body["rows"]
    end
    User.where(id: @user.id).update_all(finance_ai_categorized_at: nil)
    preview(mocked("not json at all"))
    assert_response :unprocessable_entity
    assert_equal "invalid_result", response.parsed_body["error"]
    preview(mocked, consent: "0")
    assert_response :unprocessable_entity
    assert_equal "consent_required", response.parsed_body["code"]
    assert_equal ["Uncategorized"], @user.finance_transactions.distinct.pluck(:category)
  end

  test "production refuses L4 without the second flag, logs one structured warning, and uses the legacy path" do
    messages = []
    logger = Object.new
    logger.define_singleton_method(:warn) { |message| messages << message }
    Finance::Nlp::L4Adapter.reset_production_refusal_log!
    production = ActiveSupport::EnvironmentInquirer.new("production")
    with_flag do
      Rails.stub(:env, production) do
        Rails.stub(:logger, logger) do
          refute Finance::Nlp::L4Adapter.enabled?
          refute Finance::Nlp::L4Adapter.enabled?
          assert_equal 1, messages.length
          refute_match(/qwerty|zorblax/i, messages.first)
          assert_equal "production_not_approved", JSON.parse(messages.first)["reason"]
          ENV["BILLIE_NLP_L4_PRODUCTION_APPROVED"] = "1"
          assert Finance::Nlp::L4Adapter.enabled?
        end
      end
    end
  ensure
    ENV.delete("BILLIE_NLP_L4_PRODUCTION_APPROVED")
  end

  test "MOCKED: a mix of fresh and cached rows applies as ONE batch and a single undo restores every row" do
    qwerty = @user.finance_transactions.where("description ILIKE 'qwerty%'").pluck(:id)
    zorblax = @user.finance_transactions.find_by!("description ILIKE 'zorblax%'").id
    rows = [
      {ids: qwerty.map(&:to_s), category: @shopping, model: "gemini_decisions+nlp-l4.v1", usage_event_id: nil}, # cached: no usage event
      {ids: [zorblax.to_s], category: @shopping, model: "openai+nlp-l4.v1", usage_event_id: nil}
    ]
    with_flag { post finance_categories_ai_apply_path, params: {l4: "1", assignments: rows}, as: :json }
    assert_response :success
    body = response.parsed_body
    assert_equal 3, body["updated"]
    assert_equal 1, body["batch_ids"].length
    assert_equal body["batch_id"], body["batch_ids"].first
    assert_equal 3, Finance::AuditEvent.where(user_id: @user.id, batch_id: body["batch_id"], action: "ai_apply").count
    assert_equal ["gemini_decisions+nlp-l4.v1", "openai+nlp-l4.v1"], @user.finance_transactions.where(category_source: "ai").distinct.pluck(:category_model).sort

    Finance::Ledger.new(@user).undo_batch(body["batch_id"])
    assert_equal ["Uncategorized"], @user.finance_transactions.where("description ILIKE 'qwerty%' OR description ILIKE 'zorblax%'").distinct.pluck(:category)
  end
end
