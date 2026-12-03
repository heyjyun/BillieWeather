require "test_helper"
require "timeout"

class BillieCommandRuleVersionConcurrencyTest < ActiveSupport::TestCase
  self.use_transactional_tests = false

  test "independent worker connections generate one candidate with one creation event" do
    keyword = "synthetic-#{SecureRandom.hex(8)}"
    intent = "net_worth.query"
    rule_key = "learned_net_worth_query_#{Digest::SHA256.hexdigest(keyword).first(8)}"
    report = BillieCommand::Learning::PatternDiscovery::Report.new(groups: [], conflicts: [], negatives: [], keywords: {intent => [keyword]})
    ready = Queue.new
    start = Queue.new
    workers = 2.times.map do
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          ready << true
          start.pop
          BillieCommand::Learning::RuleGenerator.new(report).call.map(&:id)
        end
      end
    end
    created = Timeout.timeout(15) do
      workers.size.times { ready.pop }
      workers.size.times { start << true }
      workers.flat_map(&:value)
    end
    stored = BillieCommand::Rule.where(rule_key: rule_key).sole
    assert_equal [stored.id], created
    assert_equal [1, "candidate", "created"], [stored.version, stored.status, stored.events.sole.action]
  ensure
    workers&.each { |worker| worker.kill.join if worker.alive? }
    BillieCommand::Rule.where(rule_key: rule_key).destroy_all if rule_key
  end
end
