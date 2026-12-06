# Multi-Account 1.0 view helpers (docs/architecture/multi-account.md §2, §4).
module MultiAccountHelper
  # This browser's listed accounts (DeviceAccounts::Entry), loaded once per request.
  def billie_device_accounts
    @billie_device_accounts ||= DeviceAccounts.for(request)
  end

  # The account menu replaces the plain account block for real people. Demo accounts and Demo Studio's synthetic
  # workspace users keep the plain block (they are never listed).
  def billie_account_menu?
    person = billie_person
    person.present? && DeviceAccounts.listable?(person)
  end

  # Entries for the menu: the signed-in person first (always shown as signed in: the request was authenticated
  # with that session), then the others in most-recently-used order.
  def billie_account_menu_entries
    person = billie_person
    others = billie_device_accounts.entries.reject { |entry| entry.user_id == person&.id }
    [[person, true, true]] + others.map { |entry| [entry.user, false, entry.usable?] }
  end

  # The opaque tag of the session this page is rendered under ("" when nobody is signed in).
  def billie_account_tag
    DeviceAccounts.tag_for(DeviceAccounts.warden_secret(session))
  end

  def billie_account_name(user) = user.nickname.presence || user.email

  def billie_account_initial(user) = billie_account_name(user).to_s.strip.first.to_s.upcase.presence || "?"

  # The account chooser on the sign-in page: listed accounts when nobody is active.
  def billie_account_chooser_entries
    return [] if user_signed_in?
    billie_device_accounts.entries
  end

  def billie_adding_account? = session[:billie_adding_account].present?
end
