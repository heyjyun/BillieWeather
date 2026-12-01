# Makes accounts administrators for one test (User#developer?: finance_owner_uid listed in BILLIE_ADMIN_OWNER_IDS,
# owner policy 2026-12-01), and restores the previous value after the test.
#
#   include AdminTestHelpers
#   setup { grant_admin!(@admin) }
module AdminTestHelpers
  def grant_admin!(*users)
    @admin_test_env_before = ENV["BILLIE_ADMIN_OWNER_IDS"] unless defined?(@admin_test_env_before)
    ENV["BILLIE_ADMIN_OWNER_IDS"] = [ENV["BILLIE_ADMIN_OWNER_IDS"], *users.map(&:finance_owner_uid)]
      .compact.reject(&:empty?).join(",")
  end

  def after_teardown
    super
    ENV["BILLIE_ADMIN_OWNER_IDS"] = @admin_test_env_before if defined?(@admin_test_env_before)
  end
end
