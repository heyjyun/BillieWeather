# Prepended to User (config/initializers/login_events.rb): the same call that increments Devise's sign_in_count
# records the login event, so the history and the counter count the same sign-ins.
module LoginEvents
  module Trackable
    def update_tracked_fields!(request)
      super.tap { LoginEvents::Recorder.web_success(self, request) }
    end
  end
end
