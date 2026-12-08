require "test_helper"

# Replays packages/finance-core/fixtures/nlp/language-cases.json (same file as the TypeScript test). ADR-007.
class Finance::Nlp::LanguageTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/nlp/language-cases.json")))

  test "detect matches every fixture case" do
    FIXTURE.fetch("cases").each do |item|
      assert_equal({ lang: item["lang"], script: item["script"], language: item["language"] }, Finance::Nlp::Language.detect(item["text"]), item["text"].inspect)
    end
  end

  test "lang keeps the original class for the dev and validation descriptions" do
    %w[dev validation].each do |name|
      File.readlines(Rails.root.join("tools/nlp-bench/corpus/#{name}.jsonl"), chomp: true).reject(&:empty?).each do |line|
        row = JSON.parse(line)
        assert_equal row["lang"], Finance::Nlp::Language.detect(row["description"])[:lang], row["id"]
      end
    end
  end
end
