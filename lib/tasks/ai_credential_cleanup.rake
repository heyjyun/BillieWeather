namespace :ai do
  desc "Count obsolete encrypted personal credentials without selecting secret values"
  task legacy_credential_inventory: :environment do
    puts Ai::LegacyCredentialCleanup.inventory.to_json
  end

  desc "Erase only obsolete ciphertext in the pinned Development database"
  task cleanup_development_credentials: :environment do
    abort "Development target required" unless Rails.env.development? && ENV["BILLIE_DB_ENV"] == "development"
    ActiveRecord::Base.connection_pool.with_connection do |db|
      BillieDatabaseTarget.verify_development_connection!(db.raw_connection)
      puts JSON.generate(erased: Ai::LegacyCredentialCleanup.apply!)
    end
  end
end
