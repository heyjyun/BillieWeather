require "json"

module Finance
  # The GLOBAL financial institution registry (docs/architecture/accounts-redesign.md). Reads
  # packages/finance-core/schema/institutions.json exactly as Fx::Registry reads currencies.json — no
  # database table, so a future bulk-import pipeline (GLEIF/FDIC/NCUA) can replace this loader's
  # internals without changing any caller. packages/finance-core/src/institutions.ts is the TS mirror
  # read by clients/universal. Personal institutions are Finance::UserInstitution (a real table,
  # per-user). This module never leaks to a real third party: all data here is public reference data.
  module InstitutionDomain
    SCHEMA_PATH = Rails.root.join("packages/finance-core/schema/institutions.json")
    DATA = JSON.parse(File.read(SCHEMA_PATH)).freeze
    INSTITUTIONS = DATA.fetch("institutions").map(&:freeze).freeze
    TYPES = DATA.fetch("institution_types").freeze
    CATEGORY_HINTS = DATA.fetch("category_hints").freeze
    BY_ID = INSTITUTIONS.index_by { |i| i.fetch("id") }.freeze
    # Supported account types (financial-schema.json account_types) by institution type; nil = unconstrained. An
    # institution's own "supported_account_types" overrides it. The TS mirror is supportedAccountTypes().
    ACCOUNT_TYPES_BY_INSTITUTION_TYPE = DATA.fetch("account_types_by_institution_type").freeze

    module_function

    def all
      INSTITUTIONS
    end

    def find(id)
      BY_ID[id.to_s]
    end

    def supported_account_types(institution)
      institution["supported_account_types"] || ACCOUNT_TYPES_BY_INSTITUTION_TYPE[institution["type"]]
    end

    # False only when the institution's list is known and lacks the type (pass the base type for a subtype).
    def supports?(institution, account_type)
      list = supported_account_types(institution)
      list.nil? || list.include?(account_type.to_s)
    end

    def display_name(institution, locale: "en")
      names = institution.fetch("display_name", {})
      names[locale.to_s].presence || names["en"].presence || institution["id"]
    end

    # Ranked, case-insensitive substring search over id, every localized display name, legal name and
    # every alias (spec §4.2: abbreviations, localized names, transliterations). Exact match first,
    # then prefix, then contains; ties keep the file's curated order.
    def search(query, locale: "en", limit: 20)
      q = query.to_s.strip.downcase
      return [] if q.empty?
      INSTITUTIONS.filter_map { |institution| [score(institution, q, locale), institution] if score(institution, q, locale) }
        .sort_by { |score_value, _| -score_value }
        .first(limit)
        .map { |_, institution| institution }
    end

    def score(institution, q, locale)
      names = searchable_names(institution, locale)
      return 100 if names.include?(q)
      return 80 if names.any? { |n| n.start_with?(q) }
      return 50 if names.any? { |n| n.include?(q) }
      nil
    end

    def searchable_names(institution, locale)
      [
        institution["id"], institution["legal_name"],
        institution.dig("display_name", "en"), institution.dig("display_name", locale.to_s),
        *institution["aliases"]
      ].compact.map(&:downcase)
    end
  end
end
