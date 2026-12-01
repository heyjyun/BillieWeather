namespace :billie do
  namespace :privacy do
    desc "Remove AI usage older than 90 days and clear sign-in IPs older than 30 days"
    task cleanup: :environment do
      puts JSON.generate(PrivacyRetention.call)
    end
  end
end
