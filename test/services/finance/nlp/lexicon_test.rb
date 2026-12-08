require "test_helper"

class Finance::Nlp::LexiconTest < ActiveSupport::TestCase
  FIXTURE = JSON.parse(File.read(Rails.root.join("packages/finance-core/fixtures/nlp/engine-cases.json")))

  test "the lexicon is consistent" do
    assert_equal [], Finance::Nlp::Lexicon.validate
  end

  test "the version is the one the TypeScript engine wrote the fixture with" do
    assert_equal FIXTURE["lexicon"], Finance::Nlp::Lexicon::VERSION
  end
end
