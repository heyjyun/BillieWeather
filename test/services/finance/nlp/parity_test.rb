require "test_helper"

# Replays packages/finance-core/fixtures/nlp/engine-cases.json (written by the TypeScript engine) through the
# Ruby port: folding, edit distance, 1178 classifications, and an engine built with personal overrides.
class Finance::Nlp::ParityTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/nlp/engine-cases.json")))

  def same?(expected, actual)
    case expected
    when Hash then actual.is_a?(Hash) && expected.all? { |key, value| actual.key?(key) && same?(value, actual[key]) }
    when Array then actual.is_a?(Array) && expected.length == actual.length && expected.zip(actual).all? { |left, right| same?(left, right) }
    when Numeric then actual.is_a?(Numeric) && (expected - actual).abs < 1e-9
    else expected == actual
    end
  end

  def differences(expected, actual, path = "")
    case expected
    when Hash
      return ["#{path}: #{actual.inspect} (expected #{expected.inspect})"] unless actual.is_a?(Hash)

      expected.flat_map { |key, value| differences(value, actual[key], "#{path}.#{key}") }
    when Array
      return ["#{path}: #{actual.inspect} (expected #{expected.inspect})"] unless actual.is_a?(Array) && actual.length == expected.length

      expected.each_with_index.flat_map { |value, index| differences(value, actual[index], "#{path}[#{index}]") }
    else
      same?(expected, actual) ? [] : ["#{path}: #{actual.inspect} (expected #{expected.inspect})"]
    end
  end

  def assert_no_mismatches(name, mismatches, total)
    assert total > 0, "#{name}: the fixture section is empty"
    shown = mismatches.first(15).map { |input, diff| "  #{input.inspect}\n" + diff.map { |line| "    #{line}" }.join("\n") }
    assert_empty mismatches, "#{name}: #{mismatches.length} of #{total} differ\n#{shown.join("\n")}"
  end

  def replay(cases, engine)
    cases.filter_map do |entry|
      input = entry["in"]
      actual = engine.classify(description: input["description"], amount_minor: input["amountMinor"], account_type: input["accountType"])
      diff = differences(entry["out"], actual)
      [input, diff] unless diff.empty?
    end
  end

  test "lexicon version matches the fixture" do
    assert_equal FIXTURE["lexicon"], Finance::Nlp::Lexicon::VERSION
  end

  test "fold, compact and skeleton" do
    mismatches = FIXTURE["fold"].filter_map do |entry|
      folded = Finance::Nlp::Fold.fold(entry["in"])
      actual = {"fold" => folded, "compact" => Finance::Nlp::Fold.compact(folded), "skeleton" => Finance::Nlp::Fold.ocr_skeleton(Finance::Nlp::Fold.compact(folded))}
      diff = differences(entry.slice("fold", "compact", "skeleton"), actual)
      [entry["in"], diff] unless diff.empty?
    end
    assert_no_mismatches "fold", mismatches, FIXTURE["fold"].length
  end

  test "edit distance" do
    mismatches = FIXTURE["distance"].filter_map do |entry|
      actual = Finance::Nlp::Fold.edit_distance(entry["left"], entry["right"], entry["limit"])
      [entry, ["#{actual} (expected #{entry["distance"]})"]] unless actual == entry["distance"]
    end
    assert_no_mismatches "distance", mismatches, FIXTURE["distance"].length
  end

  test "classification cases" do
    assert_no_mismatches "cases", replay(FIXTURE["cases"], Finance::Nlp::Classify.shared), FIXTURE["cases"].length
  end

  test "classification cases with personal overrides" do
    engine = Finance::Nlp::Classify.new(overrides: FIXTURE["overrides"])
    assert_no_mismatches "overrideCases", replay(FIXTURE["overrideCases"], engine), FIXTURE["overrideCases"].length
  end
end
