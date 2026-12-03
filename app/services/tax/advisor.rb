module Tax
  # Tax Advisor (docs/architecture/tax-department.md): provider-agnostic advisor discovery. BillieWeather runs
  # no paid geolocation/directory API and lists no advisor it has not verified itself, so this stays to two
  # things: honest links to directories the advisor's own authority or platform publishes, and the person's
  # own list of advisors they already work with. No invitations, access grants, or live search.
  module Advisor
    DIRECTORIES = [
      {key: "irs_rpo", url: "https://irs.treasury.gov/rpo/rpo.jsf"},
      {key: "quickbooks_tax_advisor", url: "https://quickbooks.intuit.com/find-a-tax-advisor/"},
      {key: "state_board", url: nil}
    ].freeze

    CONTACT_METHODS = %w[email phone website other].freeze

    module_function

    def contacts(workspace, subject_id)
      workspace.advisors.select { |row| row["subject_id"] == subject_id }
    end

    def add!(workspace, subject_id:, name:, now: Time.current, firm: nil, contact_method: nil, contact_value: nil, note: nil)
      name = name.to_s.strip.first(120)
      raise ArgumentError, "name is required" if name.empty?
      contact_method = contact_method.to_s
      raise ArgumentError, "unknown contact method" unless contact_method.empty? || CONTACT_METHODS.include?(contact_method)
      row = {
        "id" => Workspace.new_id, "subject_id" => subject_id, "name" => name,
        "firm" => firm.to_s.strip.first(120).presence, "contact_method" => contact_method.presence,
        "contact_value" => contact_value.to_s.strip.first(160).presence, "note" => note.to_s.strip.first(300).presence,
        "created_at" => now.utc.iso8601
      }.compact
      raise ArgumentError, "too many advisors" if workspace.advisors.count { |r| r["subject_id"] == subject_id } >= 20
      workspace.advisors << row
      workspace.audit!("advisor_contact_added", {"advisor" => row["id"]}, now: now)
      row
    end

    def remove!(workspace, subject_id:, id:)
      before = workspace.advisors.length
      workspace.advisors.reject! { |row| row["id"] == id && row["subject_id"] == subject_id }
      raise ActiveRecord::RecordNotFound if workspace.advisors.length == before
    end
  end
end
