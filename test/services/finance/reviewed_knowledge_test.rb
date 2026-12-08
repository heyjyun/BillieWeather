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
    # "amzn mktp" is known to System 0 since the NLP engine (BW-F12); "amzn digital" is a gap it leaves on purpose
    # (digital purchases may be shopping, books or streaming).
    with_catalog({1 => ["amzn digital", "amazon", "shopping"], 2 => ["sbux", "starbucks", "food"], 3 => ["amzn mktp", "amazon", "shopping"]}) do
      assert_equal [["publishable", nil], ["superseded", "food.coffee"], ["superseded", "shopping"]], K.assess([1, 2, 3]).map { |e| e.values_at("status", "system0_key") }
      assert_equal [{"merchant" => "amzn digital", "key" => "shopping"}], K.validated_rules([1, 2, 3])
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

  test "a conflict enters the review queue; a reviewed override decision publishes it, syncs it and outranks System 0" do
    user = create(:onboarded_user)
    global = Finance::LearningOrchestrator.scope_for(user, "global")
    conflict = {2 => ["sbux", "starbucks", "food"]}
    fake = Object.new
    def fake.category_key(description, _amount, **) = (description == "starbucks") ? "food.coffee" : "shopping"
    run = lambda do
      claimed = Finance::LearningOrchestrator.claim(global, source: "local", actor: user, request_id: SecureRandom.uuid)
      Finance::LearningOrchestrator.complete(global, claimed.id, source: "local", actor: user, proposal: Finance::LearningOrchestrator.proposal_for(claimed))
    end
    with_catalog(conflict) do
      K.refresh!
      stub_method(Finance::Categorizer, :new, fake) { run.call }
      assert_equal [{"id" => 2, "status" => "conflict", "system0_key" => "shopping"}], K.review_queue(global.reload)
      assert_empty global.published_rules, "an undecided conflict is not published"
    end
    # The governed decision is a versioned catalog change (new digest -> reviewed_catalog event -> new cycle).
    with_catalog({2 => ["sbux", "starbucks", "food", {"decision" => "override", "reviewed" => "2026-12-02", "reason" => "synthetic review"}]}) do
      K.refresh!
      stub_method(Finance::Categorizer, :new, fake) { run.call }
      assert_equal [{"merchant" => "sbux", "key" => "food", "override" => true}], global.reload.published_rules
      assert_empty K.review_queue(global)
      rule = Finance::Knowledge.snapshot(user)[:rules].find { |r| r[:merchant] == "sbux" }
      assert_equal [true, "public"], rule.values_at(:override, :source)
      assert_equal "Food & dining", Finance::Categorizer.new(user: user).categorize("sbux", BigDecimal("-5")), "the reviewed override outranks System 0's Coffee & tea"
      Finance::LearningOrchestrator.rollback(global, 0, user)
      assert_empty global.reload.published_rules
      assert_equal "Coffee & tea", Finance::Categorizer.new(user: user).categorize("sbux", BigDecimal("-5"))
    end
  end

  test "a malformed review decision refuses the publication" do
    with_catalog({2 => ["sbux", "starbucks", "food", {"decision" => "maybe"}]}) { assert_raises(ArgumentError) { K.assess([2]) } }
  end

  test "a reviewed override requires its reason and a real calendar date before publication" do
    decision = {"decision" => "override", "reviewed" => "2026-12-02", "reason" => "reviewed alias conflict"}
    [decision.except("reason"), decision.merge("reason" => "  "), decision.merge("reviewed" => "2026-02-30")].each do |invalid|
      with_catalog({2 => ["sbux", "starbucks", "food", invalid]}) do
        assert_raises(ArgumentError) { K.validated_rules([2]) }
      end
    end
  end

  test "integrity failures still refuse the publication" do
    with_catalog({9 => ["not an alias", "starbucks", "food"]}) { assert_raises(ArgumentError) { K.assess([9]) } }
    with_catalog({9 => ["sbux", "starbucks", "income"]}) { assert_raises(ArgumentError) { K.assess([9]) } }
  end
end
