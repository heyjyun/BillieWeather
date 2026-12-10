namespace :billie do
  namespace :platform_oauth do
    desc "Report stored platform OAuth credentials; CONFIRM=revoke marks every token and grant revoked (BILLIE_RELEASE_APPROVAL: optional audit label)"
    task revoke: :environment do
      # Dry run unless CONFIRM=revoke. Never deletes, never prints a token or a secret (PlatformOauthRevocation).
      exit 1 unless PlatformOauthRevocation.run
    end
  end
end
