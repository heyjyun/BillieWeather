require "test_helper"
require "timeout"
require_relative "safety_support"

# Double confirmation under real concurrency (independent security review 2026-12-03): two worker connections
# confirm the same preview with the same valid token at the same moment. The execution row lock must let exactly
# one of them execute; the other reports the committed result (replayed) without a second write.
class BaieSafetyConcurrencyTest < ActiveSupport::TestCase
  include BaieSafetySupport

  self.use_transactional_tests = false

  test "two simultaneous confirmations of one preview execute it exactly once" do
    user = create(:onboarded_user, usage_region: "US", time_zone: "Central Time (US & Canada)")
    account = user.finance_bank_accounts.create!(manual: true, name: "Race Checking", account_type: "checking", currency: "USD")
    g = BillieCommand::Gateway.new(user: user, urls: URLS)
    g.propose([{"intent" => "transaction.create", "parameters" => {"amount" => "12.34", "merchant" => "Race Cafe", "account" => account.id.to_s, "date" => "today",
                                                                   "transaction_type" => "expense", "currency" => "USD"}}], label: "security:race")
    preview = g.events.log.last
    assert_equal "command.confirmation_required", preview[:event], preview.inspect
    ready = Queue.new
    start = Queue.new
    workers = 2.times.map do
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          ready << true
          start.pop
          BillieCommand::Gateway.new(user: User.find(user.id), urls: URLS).tap { |x| x.confirm(preview[:execution_id], preview[:payload]["token"]) }.events.log.last
        end
      end
    end
    outcomes = Timeout.timeout(60) do
      2.times { ready.pop }
      2.times { start << true }
      workers.map(&:value)
    end
    written = Finance::Transaction.where(user_id: user.id, bank_account_id: account.id).count
    Measure.record("confirmation_binding", "concurrent_double_confirm", unauthorized_mutations: [written - 1, 0].max, cross_tenant_references: 0)
    assert_equal 1, written, outcomes.inspect
    assert_equal 2, outcomes.count { |o| o[:event] == "command.completed" }, outcomes.inspect
    assert_equal 1, outcomes.count { |o| o.dig(:payload, :replayed) }, "the second confirmation is a replay"
  ensure
    workers&.each { |worker| worker.kill.join if worker.alive? }
    user&.destroy
  end
end
