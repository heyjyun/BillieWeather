# Shared helpers for the Billie Credits tests. Synthetic users only; nothing here touches real accounts.
module BillieCreditsHelpers
  def with_credit_env(values)
    previous = values.keys.to_h { |key| [key, ENV[key]] }
    values.each { |key, value| ENV[key] = value }
    yield
  ensure
    previous.each { |key, value| ENV[key] = value }
  end

  def founding_member!
    user = create(:onboarded_user)
    Community::Honor.grant!(user: user, kind: "founding_member", by: nil)
    user
  end

  # Saves a rewards policy version with the given overrides (deep-merged into the policy in force).
  def save_rewards_policy!(developer, overrides)
    settings = BillieCredits::PolicyStore.settings("rewards").as_json.deep_merge(overrides)
    BillieCredits::PolicyStore.save!(kind: "rewards", settings: settings, actor: developer, note: "test")
  end

  def balance(user) = BillieCredits::WalletSummary.summary(user)
end
