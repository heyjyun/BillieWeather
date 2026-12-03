module Finance
  # Ranked institution search for the Quick Add Account picker (spec §4.2): exact match, recently
  # used, personal institutions, then other global matches, in that order. Tenant-isolated: personal
  # institutions never leak across users; global results are shared reference data only.
  class InstitutionSearch
    Result = Data.define(:kind, :id, :label, :country, :type, :recent)

    def initialize(user:, locale: "en")
      @user = user
      @locale = locale.to_s
    end

    def call(query, limit: 20)
      q = query.to_s.strip
      recent_ids = recent_global_institution_ids
      results = personal_matches(q).map { |p| Result.new(kind: "personal", id: "user:#{p.id}", label: p.name, country: p.country, type: p.institution_type, recent: false) }
      results += InstitutionDomain.search(q, locale: @locale, limit: limit).map do |institution|
        Result.new(kind: "global", id: institution["id"], label: InstitutionDomain.display_name(institution, locale: @locale),
          country: institution["country"], type: institution["type"], recent: recent_ids.include?(institution["id"]))
      end
      results.sort_by.with_index { |r, i| [r.recent ? 0 : 1, (r.kind == "personal") ? 0 : 1, i] }.first(limit)
    end

    def recent_global_institution_ids(limit: 5)
      BankAccount.where(user_id: @user.id).where.not(global_institution_id: nil)
        .order(updated_at: :desc).limit(limit).pluck(:global_institution_id).uniq
    end

    def personal_matches(q)
      return UserInstitution.none if q.blank?
      escaped = q.gsub(/[%_\\]/) { |m| "\\#{m}" }
      UserInstitution.where(user_id: @user.id).where("name ILIKE ?", "%#{escaped}%").order(:name).limit(10)
    end

    # "Use '<name>'" (spec §4): create or reuse a personal institution for this user by typed name.
    def self.resolve_custom!(user:, name:, institution_type: nil, country: nil)
      UserInstitution.find_or_create_for(user: user, name: name, institution_type: institution_type, country: country)
    end
  end
end
