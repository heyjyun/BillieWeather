module Feedback
  # Universal Feedback System switch. Owner decision D01 (2026-12-03): approved for every environment including
  # Production, gated by entitlement and role rather than environment. It is therefore on by default, and
  # BILLIE_FEATURE_FEEDBACK=0 is the operator's kill switch (every feedback endpoint then answers 404 and no
  # client shows the controls). Reporting is open to every signed-in, non-demo person; reward eligibility is a
  # separate, server-side Founding Member entitlement (Feedback::Rewards).
  module Flag
    NAME = "BILLIE_FEATURE_FEEDBACK"
    # Owner decision D05: raw attachments never enter the global corpus. Not an env switch.
    GLOBAL_ATTACHMENT_EXPORT = false

    module_function

    def enabled? = ENV[NAME] != "0"
  end
end
