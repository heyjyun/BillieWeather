require "test_helper"

class Finance::InsightCardPresentationTest < ActiveSupport::TestCase
  setup { @user = create(:onboarded_user) }

  def insight(content)
    Finance::Insight.create!(user: @user, source: "rules", kind: "general", content: content, generated_at: Time.current)
  end

  test "derives title and description from the generator's summary" do
    card = Finance::InsightCardPresentation.card_json(insight({"summary" => "You spent more on dining this month."}), feedback: nil)
    assert_equal "You spent more on dining this month.", card[:title]
    assert_equal "You spent more on dining this month.", card[:description]
  end

  test "falls back to the first action's title when there is no summary" do
    content = {"actions" => [{"title" => "Review your subscriptions", "body" => "You have 3 recurring charges."}]}
    card = Finance::InsightCardPresentation.card_json(insight(content), feedback: nil)
    assert_equal "Review your subscriptions", card[:title]
    assert_equal "generated_suggestion", card[:recommended_action][:type]
    assert_equal "Review your subscriptions", card[:recommended_action][:label]
  end

  test "has no recommended_action when the generator produced no actions" do
    card = Finance::InsightCardPresentation.card_json(insight({"summary" => "ok"}), feedback: nil)
    assert_nil card[:recommended_action]
  end

  test "builds evidence from observations when the real evidence column is empty" do
    content = {"observations" => [{"title" => "Groceries", "body" => "Up 12% from last month."}]}
    card = Finance::InsightCardPresentation.card_json(insight(content), feedback: nil)
    assert_equal [{"label" => "Groceries", "value" => "Up 12% from last month."}], card[:evidence]
  end

  test "prefers the real evidence column over derived observations once something populates it" do
    record = insight({"observations" => [{"title" => "Groceries", "body" => "..."}]})
    record.update!(evidence: [{"label" => "Real evidence", "value" => "From the new column"}])
    card = Finance::InsightCardPresentation.card_json(record, feedback: nil)
    assert_equal [{"label" => "Real evidence", "value" => "From the new column"}], card[:evidence]
  end

  test "title falls back to a generic label rather than blank when content has nothing usable" do
    card = Finance::InsightCardPresentation.card_json(insight({}), feedback: nil)
    assert_equal "Insight", card[:title]
    assert_equal "", card[:description]
  end

  test "a categorization_suggestion gets a real executable transaction.recategorize step" do
    content = {"categorization_suggestion" => {"match_key" => "zorblax atelier", "category" => "Shopping", "evidence_count" => 1}}
    card = Finance::InsightCardPresentation.card_json(insight(content), feedback: nil)
    action = card[:recommended_action]
    assert_equal "categorize_merchant", action[:type]
    assert action[:requires_confirmation]
    assert_equal [{"intent" => "transaction.recategorize", "parameters" => {"query" => "zorblax atelier", "category" => "Shopping"}}], action[:steps]
  end

  test "an ordinary generated_suggestion action has no steps, so it stays advisory-only" do
    content = {"actions" => [{"title" => "Review your subscriptions", "body" => "..."}]}
    card = Finance::InsightCardPresentation.card_json(insight(content), feedback: nil)
    assert_nil card[:recommended_action][:steps]
  end
end
