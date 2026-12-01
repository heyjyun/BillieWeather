require "test_helper"

class DeviseMailerTest < ActionMailer::TestCase
  test "the email-changed notice goes to the previous address, not the new one" do
    user = create(:onboarded_user, email: "before@example.com", nickname: "Rainy")
    assert_emails 1 do
      user.update!(email: "after@example.com")
    end
    mail = ActionMailer::Base.deliveries.last
    assert_equal ["before@example.com"], mail.to
    assert_includes mail[:to].value, "Rainy"
  end

  test "other Devise mail still goes to the account address with the display name quoted" do
    user = create(:onboarded_user, email: "reset@example.com", nickname: %(Ra"in <x@evil.test>))
    mail = DeviseMailer.reset_password_instructions(user, "synthetic-token")
    assert_equal ["reset@example.com"], mail.to
    assert_equal 1, mail.to.size
  end
end
