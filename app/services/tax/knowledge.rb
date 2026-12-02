require "json"

module Tax
  # The language-neutral Tax knowledge in packages/tax-knowledge (docs/architecture/tax-department.md):
  #
  # - knowledge/facts.json: the Tax Profile fact catalog (what can be known about a tax subject).
  # - knowledge/jurisdictions.json: every recognized jurisdiction, its official authority, and which verified
  #   rule packs calculate for it. Knowing a jurisdiction never implies calculating its tax.
  # - rules/*.json: versioned rule packs (one per jurisdiction, subject kind and tax year) with their official
  #   sources, retrieval dates, verification and review status and calculation coverage.
  #
  # Legal rules change only through reviewed edits to these files (never from user feedback or AI output).
  module Knowledge
    ROOT = Rails.root.join("packages/tax-knowledge")

    RulePack = Data.define(:id, :version, :jurisdiction, :tax_year, :effective_from, :effective_to, :currency,
      :verification_status, :review_status, :calculation_coverage, :coverage, :sources, :parameters, :applicability) do
      def family = id.sub(/\.\d{4}\z/, "")

      def verified? = verification_status == "verified_official_source"

      def calculates?(component) = coverage.fetch("calculated", []).include?(component.to_s)

      def explains_only?(component) = coverage.fetch("explained_not_calculated", []).include?(component.to_s)

      def source_for(component)
        sources.find { |source| Array(source["covers"]).any? { |covered| component.to_s == covered || component.to_s.start_with?("#{covered}.") || covered.start_with?("#{component}.") } } || sources.first
      end

      def reference = {"id" => id, "version" => version}
    end

    module_function

    def facts_catalog = @facts_catalog ||= JSON.parse(File.read(ROOT.join("knowledge/facts.json"))).freeze

    def fact_definitions = @fact_definitions ||= facts_catalog.fetch("facts").index_by { |fact| fact.fetch("key") }.freeze

    def fact(key) = fact_definitions[key.to_s]

    def fact_keys = fact_definitions.keys

    def statuses = facts_catalog.fetch("statuses")

    def provenance_sources = facts_catalog.fetch("provenance_sources")

    def subject_kinds = facts_catalog.fetch("subject_kinds")

    def classifications = facts_catalog.fetch("classifications")

    def jurisdictions = @jurisdictions ||= JSON.parse(File.read(ROOT.join("knowledge/jurisdictions.json"))).fetch("jurisdictions").freeze

    def jurisdiction(code) = jurisdictions.find { |entry| entry["code"] == code.to_s.upcase }

    def jurisdiction_codes = jurisdictions.map { |entry| entry["code"] }

    def rule_packs
      @rule_packs ||= Dir[ROOT.join("rules/*.json")].sort.map do |path|
        raw = JSON.parse(File.read(path))
        RulePack.new(id: raw.fetch("id"), version: raw.fetch("version"), jurisdiction: raw.fetch("jurisdiction"), tax_year: raw.fetch("tax_year"),
          effective_from: Date.iso8601(raw.fetch("effective_from")), effective_to: Date.iso8601(raw.fetch("effective_to")), currency: raw.fetch("currency"),
          verification_status: raw.fetch("verification_status"), review_status: raw.fetch("review_status"),
          calculation_coverage: raw.fetch("calculation_coverage"), coverage: raw.fetch("coverage").freeze, sources: raw.fetch("sources").freeze,
          parameters: raw.fetch("parameters").freeze, applicability: raw.fetch("applicability").freeze)
      end.freeze
    end

    # The verified pack that calculates for this jurisdiction and tax year, or nil (knowledge only / unsupported).
    def rule_pack_for(jurisdiction, tax_year)
      families = Array(self.jurisdiction(jurisdiction)&.fetch("calculation", nil))
      rule_packs.find { |pack| families.include?(pack.family) && pack.tax_year == tax_year.to_i && pack.verified? }
    end

    # Tax years with verified calculation support for a jurisdiction (newest first).
    def supported_years(jurisdiction)
      families = Array(self.jurisdiction(jurisdiction)&.fetch("calculation", nil))
      rule_packs.select { |pack| families.include?(pack.family) && pack.verified? }.map(&:tax_year).sort.reverse
    end

    def reset! = (@facts_catalog = @fact_definitions = @jurisdictions = @rule_packs = nil)
  end
end
