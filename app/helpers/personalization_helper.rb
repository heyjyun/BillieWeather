# View helpers for personalized messages; see app/models/personalization.rb.
module PersonalizationHelper
  # The localized message for `key`, greeting `user` by nickname when they have one.
  def personal_message(key, user = billie_person, **vars)
    Personalization.message(key, name: user&.preferred_name, **vars)
  end

  # "Good morning, Jyun!" in the person's language and time zone.
  def personal_greeting(user = billie_person, time: personal_time(user))
    Personalization.greeting(name: user&.preferred_name, time: time)
  end

  def personal_time(user = billie_person)
    Time.current.in_time_zone(user&.time_zone.presence || "America/Chicago")
  end

  # The gentle nickname suggestion for accounts created before nicknames were required.
  # Dismissing it hides it for the rest of the browser session.
  def show_nickname_prompt?(user = billie_person)
    user.present? && user.needs_nickname? && !session[:nickname_prompt_dismissed]
  end

  # The signed-in person, who is greeted and addressed. Differs from current_user only while Demo Data Studio's
  # operator has a Demo workspace selected (DemoStudio::DataContext): the data then belongs to the workspace.
  def billie_person
    (respond_to?(:authenticated_user) && authenticated_user) || current_user
  end
end
