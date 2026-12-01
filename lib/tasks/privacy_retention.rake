namespace :billie do
  namespace :privacy do
    desc "Remove AI usage older than 90 days, and login history and sign-in IPs older than five years (LoginEvents::Retention)"
    task cleanup: :environment do
      puts JSON.generate(PrivacyRetention.call)
    end
  end
end
