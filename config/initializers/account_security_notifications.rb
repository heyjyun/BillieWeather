# Adds informational security notices to User without editing app/models/user.rb (owned by another session at the
# time this was written). Equivalent to `include Users::SecurityNotifications` after `include Users::Base` in User;
# it must come after Users::Base so its update_tracked_fields! wraps Devise's.
Rails.application.config.to_prepare do
  User.include(Users::SecurityNotifications) unless User < Users::SecurityNotifications
end
