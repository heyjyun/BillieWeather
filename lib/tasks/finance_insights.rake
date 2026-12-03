namespace :finance do
  desc "Sweep action_completed insight cards for a measurable, attributable financial outcome"
  task insight_outcomes_sweep: :environment do
    swept = 0
    User.find_each do |user|
      next unless Finance::Insight.cards.exists?(user_id: user.id, outcome_state: %w[pending observed], action_state: "action_completed")
      Finance::InsightOutcomes.sweep!(user)
      swept += 1
    end
    puts JSON.generate(users_swept: swept)
  end
end
