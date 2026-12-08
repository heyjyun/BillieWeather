require "test_helper"
require_relative "support/synthetic_ledger"
require_relative "support/probe"

# Database round trips per page, kept in the ordinary suite (small ledgers, about a second). Production's
# database is a network hop away (~22 ms per round trip), so the number of round trips is most of a warm
# page's response time (docs/operations/PERFORMANCE_ARCHITECTURE.md). A budget that fails here means a page
# gained a query per row or per account, or a relation sent ahead in a batch (BaseController#warm_page_queries,
# BillieQueryPipeline) no longer matches the statement its reader runs. Raise a budget only on purpose, with
# the reason in the commit. The heavy measurements are test/performance/page_benchmark.rb.
class QueryBudgetTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieModules::SignInWithFullSidebar

  # Round trips of a warm GET, sign-in checks included (2) and the account menu (1).
  BUDGETS = {
    "/app/accounts" => 5,
    "/app" => 4,
    "/app.json?section=position" => 6,
    "/app/transactions" => 10
  }.freeze

  def ledger(transactions:, accounts:)
    user = create(:user)
    BilliePerf::SyntheticLedger.new(user: user, transactions: transactions, accounts: accounts).generate!
    user
  end

  # A request as Production sees it: nothing in the query cache when it starts.
  def measure(path)
    ActiveRecord::Base.connection_pool.clear_query_cache
    ActiveRecord::Base.connection.clear_query_cache
    BilliePerf::Probe.measure do
      get path
      [response.status, response.body.bytesize]
    end
  end

  def shapes(sample) = BilliePerf::Probe.shapes(sample.statements).map { |count, _, shape| "#{count}x #{shape.first(160)}" }.join("\n")

  # The page without what differs between two renders of the same data (per-response tokens).
  def stable(body)
    body.gsub(/(name="(?:csrf-token|authenticity_token)"\s+(?:content|value)=")[^"]+/, '\1').gsub(/(authenticity_token"\s+value=")[^"]+/, '\1')
      .gsub(/nonce="[^"]+"/, "nonce").gsub(/"csrf(Token)?":"[^"]+"/, '"csrf"')
  end

  test "each page stays within its round-trip budget, whatever the size of the ledger" do
    skip "shadow mode runs the live and the materialized computation on purpose" if Finance::Materialization.mode == "shadow"
    small = ledger(transactions: 300, accounts: 6)
    large = ledger(transactions: 1200, accounts: 18)
    counts = [small, large].map do |user|
      sign_in user
      BUDGETS.keys.each { |path| get path } # autoloading, template compilation, first-visit writes
      BUDGETS.to_h do |path, budget|
        sample = measure(path)
        assert_equal 200, sample.status, path
        assert_equal 0, sample.writes, "#{path} writes on a plain read:\n#{shapes(sample)}"
        assert_operator sample.queries, :<=, budget, "#{path} made #{sample.queries} round trips (budget #{budget}):\n#{shapes(sample)}"
        [path, sample.queries]
      end
    end
    assert_equal counts.first, counts.last, "round trips must not grow with accounts, statements or entries"
  end

  test "pages are the same with and without batching" do
    user = ledger(transactions: 400, accounts: 8)
    sign_in user
    previous = ENV["BILLIE_QUERY_PIPELINE"]
    BUDGETS.each_key do |path|
      get path
      ENV["BILLIE_QUERY_PIPELINE"] = "0"
      plain = measure(path)
      unbatched = stable(response.body)
      ENV["BILLIE_QUERY_PIPELINE"] = previous
      batched_sample = measure(path)
      assert_equal unbatched, stable(response.body), "#{path} renders differently when its reads are batched"
      assert_operator batched_sample.queries, :<, plain.queries, "#{path}: batching saves round trips"
    end
  ensure
    ENV["BILLIE_QUERY_PIPELINE"] = previous
  end
end
