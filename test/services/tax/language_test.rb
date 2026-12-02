require "test_helper"

# Natural-language extraction and intent detection (deterministic layer), measured on the labelled cases in
# packages/tax-knowledge/fixtures/language-cases.json. The test fails when precision or recall of extracted
# facts drops below the recorded floor, and every case's forbidden facts must never appear (no invented facts).
class Tax::LanguageTest < ActiveSupport::TestCase
  DATA = JSON.parse(File.read(Rails.root.join("packages/tax-knowledge/fixtures/language-cases.json")))

  test "extraction precision, recall, intent accuracy and abstention on labelled cases" do
    tp = fp = fn = 0
    intents_ok = 0
    DATA.fetch("cases").each do |c|
      result = Tax::Language::Interpreter.new(c["text"]).call
      got = result.changes.to_h { |change| [change["key"], change["value"]] }
      expected = c.fetch("facts")
      expected.each { |key, value| (got[key] == value) ? tp += 1 : fn += 1 }
      got.each { |key, value| fp += 1 unless expected[key] == value }
      Array(c["forbidden"]).each { |key| refute got.key?(key), "#{c["text"]}: must not extract #{key}" }
      Array(c["contradictions"]).each { |key| assert result.contradictions.any? { |item| item["key"] == key }, "#{c["text"]}: contradiction on #{key}" }
      intents_ok += 1 if c["intent"].nil? || c["intent"] == result.intent
    end
    precision = tp.to_f / [tp + fp, 1].max
    recall = tp.to_f / [tp + fn, 1].max
    intent_accuracy = intents_ok.to_f / DATA.fetch("cases").length
    floor = DATA.fetch("floor")
    assert_operator precision, :>=, floor.fetch("precision"), "precision #{precision.round(3)}"
    assert_operator recall, :>=, floor.fetch("recall"), "recall #{recall.round(3)}"
    assert_operator intent_accuracy, :>=, floor.fetch("intent_accuracy"), "intent accuracy #{intent_accuracy.round(3)}"
  end

  test "multi-label classification comes only from known facts" do
    workspace = Tax::Workspace.blank
    profile = Tax::Profile.new(workspace, tax_year: 2025)
    assert_empty profile.classifications
    profile.set!("income.employment", true, source: "user_input")
    profile.set!("income.self_employment", true, source: "user_input")
    profile.set!("income.rental", true, source: "user_input")
    assert_equal %w[employee self_employed landlord], profile.classifications
  end

  test "a statement that contradicts the confirmed profile is reported, not applied" do
    workspace = Tax::Workspace.blank
    profile = Tax::Profile.new(workspace, tax_year: 2025)
    profile.set!("household.married", true, source: "user_input")
    result = Tax::Language::Interpreter.new("I'm single", profile: profile).call
    assert_equal [{"key" => "household.married", "values" => [true, false], "kind" => "with_profile"}], result.contradictions
    assert profile.true?("household.married"), "interpreting never writes the profile"
  end
end
