namespace :finance do
  desc "Refresh opted-in users' deterministic financial reviews for the last complete local period"
  task scheduled_reviews: :environment do
    failures = 0
    Ai::Preference.where.not(review_cadence: nil).includes(:user).find_each do |preference|
      Finance::ScheduledReview.refresh(preference.user)
    rescue StandardError => error
      failures += 1
      Rails.logger.error("Scheduled review #{preference.id} failed (#{error.class})")
    end
    abort "#{failures} scheduled reviews need retry" unless failures.zero?
  end
end
