module Tax
  # The Tax Profile of one subject for one tax year, read from the workspace facts (Tax::Workspace).
  #
  # Facts are multi-dimensional (residency, household, income sources, business, assets, history, life events)
  # and every fact keeps its status and provenance, so the page can tell confirmed facts from AI-inferred,
  # document-verified, professionally reviewed, unknown and contradicted ones. Nothing here assumes a value: a
  # missing fact is unknown, and `value` returns nil for it.
  #
  # Writing goes through `set!`, which enforces the rules:
  # - values are validated against the fact catalog (packages/tax-knowledge/knowledge/facts.json);
  # - a value from AI or records that differs from a confirmed value never replaces it: the fact becomes
  #   "contradicted" and keeps both until the person resolves it;
  # - consequential facts proposed by AI or records must go through a proposal the person confirms
  #   (Tax::Proposals); `set!` refuses them unless the source is the person.
  class Profile
    PERSON_SOURCES = %w[user_input user_confirmation professional_review document].freeze
    STATUS_FOR_SOURCE = {
      "user_input" => "confirmed", "user_confirmation" => "confirmed", "professional_review" => "professionally_reviewed",
      "document" => "document_verified", "financial_records" => "inferred", "ai_inference" => "inferred"
    }.freeze
    CLASSIFICATION_RULES = {
      "employee" => ->(p) { p.true?("income.employment") },
      "self_employed" => ->(p) { p.true?("income.self_employment") },
      "business_owner" => ->(p) { p.true?("business.owner") },
      "employer" => ->(p) { p.value("business.employee_count").to_i.positive? },
      "investor" => ->(p) { p.true?("income.investment") },
      "landlord" => ->(p) { p.true?("income.rental") },
      "retiree" => ->(p) { p.true?("income.retirement") },
      "cross_border" => ->(p) { p.true?("income.foreign") || p.true?("residency.changed_this_year") },
      "household_with_dependents" => ->(p) { p.value("household.dependents").to_i.positive? }
    }.freeze

    class InvalidValue < StandardError; end
    class ConfirmationRequired < StandardError; end

    attr_reader :workspace, :subject_id, :tax_year

    def initialize(workspace, subject_id: nil, tax_year: nil)
      @workspace = workspace
      @subject_id = subject_id || workspace.active_subject&.fetch("id")
      @tax_year = (tax_year || Date.current.year).to_i
    end

    def subject = workspace.subject(subject_id)

    # The fact for this year, falling back to a year-independent fact (tax_year nil, e.g. residency set once).
    def fact(key) = workspace.fact(subject_id, tax_year, key) || workspace.fact(subject_id, nil, key)

    def value(key)
      row = fact(key)
      (row && row["status"] != "unknown") ? row["value"] : nil
    end

    def true?(key) = value(key) == true

    def status(key) = fact(key)&.fetch("status") || "unknown"

    def known?(key) = !value(key).nil?

    def contradictions = workspace.facts_for(subject_id, tax_year).select { |row| row["status"] == "contradicted" }

    # Multi-label: every classification whose rule matches. Labels come only from known facts.
    def classifications = CLASSIFICATION_RULES.select { |_, rule| rule.call(self) }.keys

    def jurisdiction = value("residency.country")

    # Calculation currency: the verified rule pack's, else the jurisdiction's (nil when unknown).
    def currency
      pack = jurisdiction && Knowledge.rule_pack_for(jurisdiction, tax_year)
      pack&.currency || Knowledge.jurisdiction(jurisdiction.to_s)&.fetch("currency", nil)
    end

    # Which facts matter for this subject now: catalog facts whose relevant_when conditions hold.
    def relevant_keys
      Knowledge.fact_definitions.values.select { |definition| relevant?(definition) }.map { |definition| definition["key"] }
    end

    def relevant?(definition)
      Array(definition["relevant_when"]).all? { |key, expected| value(key) == expected }
    end

    # Sets a fact. Returns the stored row. See the class comment for the rules.
    def set!(key, raw_value, source:, ref: nil, note: nil, year_scope: :year, now: Time.current)
      definition = Knowledge.fact(key) or raise InvalidValue, "unknown fact #{key}"
      source = source.to_s
      raise InvalidValue, "unknown source" unless STATUS_FOR_SOURCE.key?(source)
      raise ConfirmationRequired, key if definition["consequential"] && !PERSON_SOURCES.include?(source)
      parsed = self.class.coerce(definition, raw_value)
      year = (year_scope == :all) ? nil : tax_year
      row = workspace.fact(subject_id, year, key)
      provenance = {"source" => source, "ref" => ref, "note" => note.to_s.first(300).presence, "at" => now.utc.iso8601}.compact
      if row.nil?
        row = {"id" => Workspace.new_id, "subject_id" => subject_id, "tax_year" => year, "key" => key}
        workspace.facts << row
      elsif !PERSON_SOURCES.include?(source) && %w[confirmed professionally_reviewed document_verified].include?(row["status"]) && row["value"] != parsed
        row["status"] = "contradicted"
        (row["conflicts"] ||= []) << {"value" => parsed}.merge(provenance)
        return row
      end
      previous = row["value"]
      row.merge!("value" => parsed, "status" => parsed.nil? ? "unknown" : STATUS_FOR_SOURCE.fetch(source), "provenance" => provenance)
      row.delete("conflicts") if PERSON_SOURCES.include?(source)
      (row["history"] ||= []) << {"value" => previous, "at" => now.utc.iso8601} unless previous.nil? || previous == parsed
      row["history"] = row["history"].last(10) if row["history"]
      row
    end

    # Marks a fact explicitly unknown ("I don't know"), which is different from never asked.
    def mark_unknown!(key, now: Time.current) = set!(key, nil, source: "user_input", now: now)

    def self.coerce(definition, raw)
      return nil if raw.nil? || (raw.is_a?(String) && raw.strip.empty?)
      case definition["type"]
      when "boolean"
        return raw if [true, false].include?(raw)
        return true if %w[true 1 yes on].include?(raw.to_s.downcase)
        return false if %w[false 0 no off].include?(raw.to_s.downcase)
        raise InvalidValue, definition["key"]
      when "integer"
        number = Integer(raw.to_s, exception: false)
        raise InvalidValue, definition["key"] unless number && number >= 0 && number < 100_000
        number
      when "money"
        amount = Money.parse(raw)
        raise InvalidValue, definition["key"] unless amount && amount >= 0
        Money.to_s(amount)
      when "enum"
        raise InvalidValue, definition["key"] unless definition["values"].include?(raw.to_s)
        raw.to_s
      when "jurisdiction"
        code = raw.to_s.strip.upcase
        raise InvalidValue, definition["key"] unless Knowledge.jurisdiction_codes.include?(code)
        code
      else
        text = raw.to_s.strip
        raise InvalidValue, definition["key"] if text.length > 120
        text
      end
    end
  end
end
