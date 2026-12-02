require "test_helper"
require_relative "../../support/billie_method_stub"

# Reviewed public knowledge is assessed against the current System 0 before publication (and on rollback): gaps are
# publishable, entries System 0 already files under the same key are superseded, entries it files elsewhere are
# conflicts; integrity failures refuse the whole publication. Precedence: see Finance::ReviewedKnowledge.
class Finance::ReviewedKnowledgeTest < ActiveSupport::TestCase
  include BillieMethodStub
  K = Finance::ReviewedKnowledge

  def with_catalog(catalog)
    original = K::CATALOG
    K.send(:remove_const, :CATALOG)
    K.const_set(:CATALOG, catalog.freeze)
    yield
  ensure
    K.send(:remove_const, :CATALOG)
    K.const_set(:CATALOG, original)
  end

  test "the real catalog is fully covered by System 0 since c72f995a: superseded, nothing published, no error" do
    assert_equal %w[superseded superseded superseded], K.assess(K::CATALOG.keys).pluck("status")
    assert_empty K.validated_rules(K::CATALOG.keys)
  end

  test "a System 0 gap is publishable; an entry System 0 already covers is superseded" do
    with_catalog({1 => ["amzn mktp", "amazon", "shopping"], 2 => ["sbux", "starbucks", "food"]}) do
      assert_equal [["publishable", nil], ["superseded", "food.coffee"]], K.assess([1, 2]).map { |e| e.values_at("status", "system0_key") }
      assert_equal [{"merchant" => "amzn mktp", "key" => "shopping"}], K.validated_rules([1, 2])
    end
  end

  test "a merchant System 0 files under another key than the reviewed one is a conflict and is not published" do
    # Simulated System 0 change: the canonical name still files under food, the alias now under transport.
    fake = Object.new
    def fake.category_key(description, _amount, **) = (description == "starbucks") ? "food.coffee" : "transport"
    with_catalog({2 => ["sbux", "starbucks", "food"]}) do
      stub_method(Finance::Categorizer, :new, fake) do
        entry = K.assess([2]).sole
        assert_equal ["conflict", "transport"], entry.values_at("status", "system0_key")
        assert_empty K.validated_rules([2])
      end
    end
  end

  test "integrity failures still refuse the publication" do
    with_catalog({9 => ["not an alias", "starbucks", "food"]}) { assert_raises(ArgumentError) { K.assess([9]) } }
    with_catalog({9 => ["sbux", "starbucks", "income"]}) { assert_raises(ArgumentError) { K.assess([9]) } }
  end
end
