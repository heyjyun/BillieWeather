require "test_helper"

class Ai::BillingTest < ActiveSupport::TestCase
  test "a simulated checkout activates entitlements and ignores duplicate or older notifications" do
    user = create(:onboarded_user)
    other = create(:onboarded_user)
    plan = Ai::Plan.create!(key: "fixture_plus", name: "Fixture Plus", active: true, price_cents: 100, monthly_request_allowance: 25)
    provider = Ai::Billing::TestProvider.new
    checkout = provider.checkout(user: user, plan: plan)
    refute provider.charges_enabled?
    assert_equal Ai::Plan::FREE, Ai::Entitlements.plan_for(user).key

    window = {period_start: Time.current, period_end: 20.days.from_now}
    provider.receive(user: user, checkout: checkout, sequence: 1, status: "trialing", **window)
    assert_equal plan.key, Ai::Entitlements.plan_for(user).key
    provider.receive(user: user, checkout: checkout, sequence: 3, status: "past_due", **window)
    provider.receive(user: user, checkout: checkout, sequence: 2, status: "active", **window)
    provider.receive(user: user, checkout: checkout, sequence: 3, status: "active", **window)
    assert_equal Ai::Plan::FREE, Ai::Entitlements.plan_for(user).key
    subscription = Ai::Subscription.for(user)
    refute subscription.cancel!
    refute subscription.resume!
    assert_equal "past_due", subscription.reload.status
    assert_equal Ai::Plan::FREE, subscription.effective_plan.key
    assert_raises(Ai::Error) { provider.receive(user: other, checkout: checkout, sequence: 4, status: "active", **window) }
    assert_nil Ai::Subscription.find_by(user: other)
    provider.receive(user: user, checkout: checkout, sequence: 4, status: "active", **window)
    assert_equal 25, Ai::Entitlements.plan_for(user).monthly_request_allowance
  end
end
