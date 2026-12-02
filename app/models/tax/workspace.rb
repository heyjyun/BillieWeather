require "securerandom"

module Tax
  # A person's Tax workspace: one versioned, JSON-serializable document holding the Tax domain's logical
  # entities (docs/architecture/tax-department.md, "Data architecture"):
  #
  #   subjects     TaxSubject       individuals, households and businesses the person files or plans for
  #   facts        TaxProfile       one current fact per (subject, tax year, key) with status and provenance
  #   proposals                     changes suggested from language, AI or records, waiting for confirmation
  #   mappings     TaxTransactionMapping  tax treatment of ledger transactions (never a copy of the ledger)
  #   payments     TaxPayment       estimated payments, withholding and balances paid
  #   obligations  TaxObligation    obligations the person added (rule-derived ones are computed, not stored)
  #   documents    TaxDocument/TaxEvidence  expected and received tax documents, linked to receipts
  #   calculations TaxCalculation   reproducible calculation snapshots (inputs, rules, steps, results)
  #   scenarios    TaxScenario      saved what-if changes
  #   advisors, grants, reviews     TaxAdvisorAccess / TaxReview
  #   filings      TaxFilingRecord  filing records the person keeps (BillieWeather never files)
  #   learning     TaxLearningEvent corrections and confirmations (personal rules only)
  #   audit                         who changed what, newest last
  #
  # Ids are random ("tx_" + 12 hex). Money is stored as decimal strings. Nothing here talks to a database:
  # Tax::WorkspaceStore loads and saves it.
  class Workspace
    FORMAT = 1
    PRIMARY_SUBJECT_ID = "tx_primary"
    COLLECTIONS = %w[subjects facts proposals payments obligations documents calculations scenarios advisors grants reviews filings learning audit].freeze
    LIMITS = {"calculations" => 40, "learning" => 500, "audit" => 500, "proposals" => 100}.freeze

    attr_reader :data

    def self.blank(now: Time.current)
      data = {"format" => FORMAT, "revision" => 0, "settings" => {}, "mappings" => {}}
      COLLECTIONS.each { |name| data[name] = [] }
      workspace = new(data)
      # The primary subject has a fixed id so an unsaved blank workspace and the one saved from it agree.
      subject = workspace.add_subject(kind: "individual", name: nil, primary: true, now: now, id: PRIMARY_SUBJECT_ID)
      workspace.settings["active_subject_id"] = subject["id"]
      workspace
    end

    def initialize(data)
      @data = data.deep_dup
      @data["settings"] ||= {}
      @data["mappings"] ||= {}
      COLLECTIONS.each { |name| @data[name] ||= [] }
    end

    def self.new_id = "tx_#{SecureRandom.hex(6)}"

    def revision = data["revision"].to_i

    def settings = data["settings"]

    COLLECTIONS.each { |name| define_method(name) { data[name] } }

    def mappings = data["mappings"]

    def to_h = data

    # ---- subjects ---------------------------------------------------------------------------------------

    def subject(id) = subjects.find { |row| row["id"] == id }

    def primary_subject = subjects.find { |row| row["primary"] } || subjects.first

    def active_subject = subject(settings["active_subject_id"]) || primary_subject

    def add_subject(kind:, name:, primary: false, now: Time.current, id: nil)
      raise ArgumentError, "unknown subject kind" unless Knowledge.subject_kinds.include?(kind.to_s)
      row = {"id" => id || self.class.new_id, "kind" => kind.to_s, "name" => name.to_s.strip.first(80).presence, "primary" => primary, "created_at" => now.utc.iso8601}
      subjects << row
      row
    end

    # ---- facts ------------------------------------------------------------------------------------------

    def fact(subject_id, tax_year, key)
      facts.find { |row| row["subject_id"] == subject_id && row["tax_year"] == tax_year && row["key"] == key.to_s }
    end

    def facts_for(subject_id, tax_year) = facts.select { |row| row["subject_id"] == subject_id && row["tax_year"] == tax_year }

    # ---- audit and learning -----------------------------------------------------------------------------

    def audit!(action, detail = {}, now: Time.current)
      audit << {"at" => now.utc.iso8601, "action" => action.to_s, "detail" => detail.compact}
      trim!("audit")
    end

    def learn!(kind, detail = {}, now: Time.current)
      learning << {"at" => now.utc.iso8601, "kind" => kind.to_s}.merge(detail.compact)
      trim!("learning")
    end

    def trim!(name)
      limit = LIMITS[name]
      data[name] = data[name].last(limit) if limit && data[name].length > limit
    end

    def find(collection, id) = data.fetch(collection.to_s).find { |row| row["id"] == id }
  end
end
