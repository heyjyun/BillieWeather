module Ai
  # Deployment-versioned instructions (BAIE phase 23). Only repository assets may supply text, and every
  # revision is immutable: its file must match the recorded SHA-256, and a version is never reused.
  #
  # Lifecycle: candidate -> testing -> approved -> active. Any non-active revision may be rejected; an approved
  # or active revision may be revoked. A superseded active revision returns to approved and is retained so it can
  # be selected again. Every revision records its scope, the model/API capabilities it requires, its provenance,
  # its parent (version and digest), its transition history and its aggregate evaluation history. A transition
  # into approved or active needs a qualified evaluation recorded on the revision itself; only the pre-registry
  # baseline revisions (provenance.baseline) were activated without one. An active revision with a parent must
  # name a retained rollback revision.
  #
  # Entry points are declared in bindings.json with the scope they use and the capabilities they supply. The
  # selected revision for an id must cover every binding's scope and require only capabilities that binding
  # supplies, otherwise loading fails before any request is served.
  #
  # Immediate rollback: BILLIE_INSTRUCTION_ROLLBACK="id@version,..." selects a retained, previously active
  # revision at boot without a build. Candidates, testing, rejected and revoked revisions can never be selected.
  module InstructionRegistry
    Entry = Data.define(:id, :version, :status, :scope, :requires, :provenance, :evaluations, :parent, :parent_sha256,
      :rollback_to, :transitions, :sha256, :text) do
      def ever_active? = transitions.any? { |t| t["to"] == "active" }
      def baseline? = provenance["baseline"] == true
    end
    Binding = Data.define(:entry_point, :source, :id, :scope, :capabilities)

    STATES = %w[candidate testing approved active rejected revoked].freeze
    TRANSITIONS = {
      nil => %w[candidate], "candidate" => %w[testing rejected], "testing" => %w[approved rejected],
      "approved" => %w[active rejected revoked], "active" => %w[approved revoked], "rejected" => [], "revoked" => []
    }.freeze
    SELECTABLE = %w[approved active].freeze
    # Phase 23 instruction families and the capabilities an entry point can supply.
    SCOPES = %w[intent_classification entity_resolution api_routing context_assembly tool_selection task_planning
      structured_output financial_explanation complex_reasoning].freeze
    CAPABILITIES = %w[text tools json_schema streaming].freeze
    IDENTIFIER = /\A[a-z][a-z0-9_]{0,63}\z/
    VERSION = /\A[a-z0-9][a-z0-9.-]{0,63}\z/
    DIGEST = /\A[0-9a-f]{64}\z/
    DATE = /\A\d{4}-\d{2}-\d{2}\z/
    EVIDENCE = /\A(baseline|cluster:[0-9a-f]{16}|evaluation:[a-z0-9][a-z0-9.-]{0,63}|review:[A-Za-z0-9._-]{1,64}|monitor:[a-z0-9][a-z0-9.-]{0,63})\z/
    MAX_BYTES = 8192
    # A revision may grow by at most 10% (plus 256 bytes) over its parent: no uncontrolled prompt growth.
    GROWTH = 1.10
    GROWTH_SLACK = 256
    EVALUATION_KEYS = %w[id on suite split cases correct safety_failures input_tokens cost_micros latency_ms_p95 verdict].freeze
    SPLITS = %w[regression heldout].freeze

    module_function

    def load(root)
      versions = {}
      JSON.parse(root.join("registry.json").read, freeze: true).each do |record|
        id, version, state = record.values_at("id", "version", "status")
        raise ArgumentError, "invalid instruction manifest" unless IDENTIFIER.match?(id) && VERSION.match?(version) && STATES.include?(state)
        key = [id, version].freeze
        raise ArgumentError, "duplicate instruction revision" if versions.key?(key)
        text = root.join(id, "#{version}.txt").read.freeze
        sha = record.fetch("sha256")
        raise ArgumentError, "instruction integrity" unless text.bytesize.between?(1, MAX_BYTES) && Digest::SHA256.hexdigest(text) == sha
        versions[key] = Entry.new(id:, version:, status: state, scope: record.fetch("scope"), requires: record.fetch("requires"),
          provenance: record.fetch("provenance"), evaluations: record.fetch("evaluations"), parent: record.fetch("parent"),
          parent_sha256: record["parent_sha256"], rollback_to: record.fetch("rollback_to"), transitions: record.fetch("transitions"),
          sha256: sha, text:)
      end
      versions.each_value { |entry| validate!(entry, versions) }
      digests = versions.values.map(&:sha256)
      raise ArgumentError, "duplicated instruction text" unless digests.uniq.size == digests.size
      versions.values.group_by(&:id).each_value do |entries|
        raise ArgumentError, "multiple active instruction revisions" if entries.count { |e| e.status == "active" } > 1
      end
      versions.freeze
    end

    def validate!(entry, versions)
      fail_with = ->(reason) { raise ArgumentError, "instruction #{entry.id}@#{entry.version}: #{reason}" }
      fail_with.call("scope") unless entry.scope.is_a?(Array) && entry.scope.any? && (entry.scope - SCOPES).empty?
      fail_with.call("capabilities") unless entry.requires.is_a?(Array) && entry.requires.any? && (entry.requires - CAPABILITIES).empty?
      fail_with.call("provenance") unless entry.provenance.is_a?(Hash) && entry.provenance["source"].is_a?(String)
      evaluations = entry.evaluations
      fail_with.call("evaluations") unless evaluations.is_a?(Array) && evaluations.all? { |e| evaluation?(e) }
      fail_with.call("evaluation ids") unless evaluations.map { |e| e["id"] }.uniq.size == evaluations.size
      history = entry.transitions
      fail_with.call("transitions") unless history.is_a?(Array) && history.any? && history.all? { |t|
        t.is_a?(Hash) && t.keys.sort == %w[evidence on to] && DATE.match?(t["on"]) && EVIDENCE.match?(t["evidence"])
      }
      if entry.baseline?
        # Pre-registry text that was already in service: a single recorded activation, no parent.
        fail_with.call("baseline") unless entry.parent.nil? && history.first == history.first.merge("to" => "active", "evidence" => "baseline")
        steps = history.drop(1)
        previous = "active"
      else
        steps = history
        previous = nil
      end
      steps.each do |step|
        to = step["to"]
        fail_with.call("transition #{previous || "new"}->#{to}") unless TRANSITIONS.fetch(previous).include?(to)
        if to == "approved" && previous == "testing"
          reference = step["evidence"].delete_prefix("evaluation:")
          qualified = evaluations.any? { |e| e["id"] == reference && e["verdict"] == "qualified" }
          both = SPLITS.all? { |split| evaluations.any? { |e| e["split"] == split && e["verdict"] == "qualified" } }
          fail_with.call("approved without qualified regression and held-out evaluations") unless step["evidence"].start_with?("evaluation:") && qualified && both
        end
        # Promotion and restoration are reviewed configuration changes.
        fail_with.call("activation without review") if to == "active" && !step["evidence"].start_with?("review:")
        previous = to
      end
      fail_with.call("status does not match its transitions") unless history.last["to"] == entry.status
      unless entry.parent.nil?
        parent = versions[[entry.id, entry.parent]]
        fail_with.call("unknown parent") unless parent && parent.sha256 == entry.parent_sha256
        fail_with.call("instruction growth") if entry.text.bytesize > (parent.text.bytesize * GROWTH).floor + GROWTH_SLACK
      end
      if entry.status == "active" && entry.parent
        target = versions[[entry.id, entry.rollback_to.to_s]]
        fail_with.call("active revision without a retained rollback") unless target && target.status == "approved" && target.ever_active?
      end
    end

    def evaluation?(e)
      e.is_a?(Hash) && (e.keys - EVALUATION_KEYS).empty? && VERSION.match?(e["id"].to_s) && DATE.match?(e["on"].to_s) &&
        SPLITS.include?(e["split"]) && %w[qualified rejected].include?(e["verdict"]) && e["suite"].is_a?(String) &&
        %w[cases correct safety_failures].all? { |k| e[k].is_a?(Integer) && e[k] >= 0 } && e["correct"] <= e["cases"]
    end
    private_class_method :validate!, :evaluation?

    def load_bindings(root)
      JSON.parse(root.join("bindings.json").read, freeze: true).map do |record|
        binding = Binding.new(**record.slice("entry_point", "source", "id", "scope", "capabilities").transform_keys(&:to_sym))
        valid = binding.entry_point.is_a?(String) && IDENTIFIER.match?(binding.id) && (binding.scope - SCOPES).empty? &&
          binding.scope.any? && (binding.capabilities - CAPABILITIES).empty?
        raise ArgumentError, "invalid instruction binding" unless valid
        binding
      end.tap do |bindings|
        raise ArgumentError, "duplicate instruction binding" unless bindings.map(&:entry_point).uniq.size == bindings.size
      end.freeze
    end

    # "id@version,id@version" -> {id => version}
    def parse_rollback(value)
      value.to_s.split(",").map(&:strip).reject(&:empty?).to_h do |pair|
        id, version = pair.split("@", 2)
        raise ArgumentError, "invalid instruction rollback" unless IDENTIFIER.match?(id.to_s) && VERSION.match?(version.to_s)
        [id, version]
      end
    end

    # The revision each id serves: its active revision unless a rollback selects a retained, previously active one.
    def select(revisions, bindings, rollback = {})
      selected = revisions.values.select { |entry| entry.status == "active" }.index_by(&:id)
      rollback.each do |id, version|
        entry = revisions[[id, version]]
        raise ArgumentError, "instruction rollback #{id}@#{version} is not a retained revision" unless entry && SELECTABLE.include?(entry.status) && entry.ever_active?
        selected[id] = entry
      end
      bindings.each do |binding|
        entry = selected[binding.id]
        raise ArgumentError, "no instruction for #{binding.entry_point}" unless entry
        raise ArgumentError, "#{binding.entry_point} is outside #{entry.id}@#{entry.version} scope" unless (binding.scope - entry.scope).empty?
        raise ArgumentError, "#{binding.entry_point} lacks capabilities for #{entry.id}@#{entry.version}" unless (entry.requires - binding.capabilities).empty?
      end
      selected.freeze
    end

    ROOT = Rails.root.join("config/baie_instructions")
    REVISIONS = load(ROOT)
    BINDINGS = load_bindings(ROOT)
    ROLLBACK = parse_rollback(ENV["BILLIE_INSTRUCTION_ROLLBACK"]).freeze
    ACTIVE = select(REVISIONS, BINDINGS, ROLLBACK)

    # The revision serving an id (after any rollback).
    def active(id) = ACTIVE.fetch(id)

    # The revision for a declared entry point. Undeclared entry points cannot obtain instruction text.
    def bind(entry_point)
      binding = BINDINGS.find { |b| b.entry_point == entry_point }
      raise KeyError, "undeclared instruction entry point" unless binding
      ACTIVE.fetch(binding.id)
    end

    # Every retained revision of an id, oldest first, with its transitions and aggregate evaluations.
    def history(id) = REVISIONS.values.select { |entry| entry.id == id }.sort_by { |entry| entry.transitions.first["on"] + entry.version }
  end
end
