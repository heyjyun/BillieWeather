class DeviseMailerPreview < ActionMailer::Preview
  # TODO: We probably want to turn on the :confirmable feature
  # def confirmation_instructions
  #   Devise::Mailer.confirmation_instructions(User.first, "faketoken")
  # end

  def reset_password_instructions
    DeviseMailer.reset_password_instructions(User.first, "faketoken")
  end

  def unlock_instructions
    DeviseMailer.unlock_instructions(User.first, "faketoken")
  end

  def email_changed
    DeviseMailer.email_changed(User.first)
  end

  def password_changed
    DeviseMailer.password_change(User.first)
  end
end
