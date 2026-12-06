module Baie
  # BAIE semantic and capability registry (master deliverable 7, Phase 13): one machine-readable contract per
  # financial tool, derived from the registries that actually execute them, never hand-maintained:
  #
  #   billie_command   BillieCommand::Registry::COMMANDS (incl. FixedAssetCommands) — the command bar, the apps'
  #                    interpreter and Ask Billie proposals all execute these through BillieCommand::Gateway
  #   agent_read       Ai::Tools::SUMMARY_TOOL + Ai::FinancialReads::TOOLS — Ask Billie's deterministic reads
  #   agent_write      Ai::CommandTools — registry mutations an agent may PROPOSE (the person confirms)
  #   manifest         config/smart_command/web-manifest.json (Finance::SmartCommand::Manifest) — legacy reads still
  #                    offered to agents; its writes only serve already-issued plans
  #
  # Written to config/baie/tool_contracts.json by `bin/rails baie:tool_contracts`. test/services/baie/
  # tool_contracts_test.rb fails when the file is stale (a registration added, removed or changed without
  # regenerating), when an advertised agent capability resolves to nothing, when a catalog module has neither a
  # tool nor a documented exemption, or when a declared read output no longer matches what the read returns.
  #
  # What the registries cannot express is declared in SEMANTICS below (effect class beyond read/mutate, module of
  # agent reads, output keys of agent reads). Every key there must name a real registration (a stale entry fails).
  module ToolContracts
    PATH = "config/baie/tool_contracts.json"
    SCHEMA_VERSION = "1"
    EFFECTS = %w[read calc simulate navigate propose mutate legacy_mutate].freeze

    # Effect class of reads that compute rather than report (calc) or model a what-if from supplied inputs
    # (simulate). Every other read is "read"; registry mutations are "mutate"; agent writes are "propose".
    EFFECT_OVERRIDES = {
      "command:forecast.run" => "calc", "command:fixed_asset.depreciation.query" => "calc", "command:tax.ask" => "calc",
      "command:financing.simulate" => "simulate", "command:navigation.open" => "navigate",
      "agent_read:billie_forecast" => "calc", "agent_read:billie_fx_convert" => "calc", "agent_read:billie_fx_rate" => "read",
      "manifest:app.navigate" => "navigate"
    }.freeze

    # Agent reads: modules (module-catalog.json ids; receivables is a feature-flagged module outside the catalog),
    # the top-level keys of `data`, and the decimal units of the values. Keys are verified against the live read by
    # the contract test. `delegated` names the service whose hash is passed through unchanged.
    READS = {
      "billie_financial_summary" => {modules: %w[overview reports], output: %w[today currency income expenses net transaction_count uncategorized_count
        tax_review_count period_start period_end categories monthly monthly_categories missing_valuations tax_country tax_profile],
                                     units: "amounts are decimal strings fixed to data.currency's minor units (Fx::Registry.fixed), converted at booking-date reference rates; rows without a rate are counted in missing_valuations and left out of the totals"},
      "billie_fx_rate" => {modules: %w[multi_currency], output: nil, delegated: "Finance::Fx::History#convert", units: "rate as a decimal string; amount fixed at 1"},
      "billie_fx_convert" => {modules: %w[multi_currency], output: nil, delegated: "Finance::Fx::History#convert", units: "input amount is an exact decimal string (Fx::Registry.decimal); output decimal strings in the target currency"},
      "billie_fx_status" => {modules: %w[multi_currency], output: nil, delegated: "Finance::Fx::Preferences#status", units: "no amounts"},
      "billie_fx_position" => {modules: %w[accounts overview], output: nil, delegated: "Finance::Fx::Portfolio#value", units: "decimal strings in `to` (default: book base currency), market reference rates"},
      "billie_account_currencies" => {modules: %w[accounts], output: %w[as_of display_currency snapshot_id accounts total_active_accounts omitted_accounts
        pending_estimate_limit_per_account pending_estimate_order rules], units: "native balances as decimal strings in each row's currency; consolidated.net in display_currency (market reference, an estimate of value)"},
      "billie_transaction_amounts" => {modules: %w[transactions], output: %w[display_currency limit has_more order transactions rules],
                                       units: "original/confirmed/pending amounts in their own currencies; display in display_currency; pending_estimate is never a confirmed amount"},
      "billie_forecast" => {modules: %w[forecast], output: %w[currency current_balance projected_balance balance_available balance_complete daily_income
        daily_expenses history_days days has_history method missing_valuations unvalued_recurring_rules evidence_warnings assumptions first_shortfall],
                            units: "BigDecimal amounts in data.currency (book base currency); projected_balance is nil when no balance is known"},
      "billie_budgets" => {modules: %w[budgets], output: %w[budgets total_count currency], units: "BigDecimal amounts in data.currency (profile currency)"},
      "billie_recurring" => {modules: %w[recurring], output: %w[recurring total_count currency], units: "template amounts are decimal strings in original_currency when set, else data.currency"},
      "billie_audit" => {modules: %w[transactions financial_data_hub], output: %w[duplicate_candidates uncategorized_entries], units: "counts only"},
      "billie_inbox" => {modules: %w[import receipts financial_data_hub], output: %w[statement_drafts receipts unassigned_statements], units: "counts only"},
      "billie_reconcile" => {modules: %w[receipts financial_data_hub], output: %w[review_counts as_of count_basis review_scopes], units: "counts only"},
      "billie_project_report" => {modules: %w[reports], output: %w[source dimension period_start period_end currency valuation_basis valuation_complete
        missing_valuations known_totals groups omitted_valued_groups], units: "decimal strings in data.currency at booking-date rates; known_totals is nil when nothing is valued"},
      "billie_tax_records" => {modules: %w[tax_preparation], output: %w[period_start period_end tax_country taxpayer_type flagged_count source tax_law_sources], units: "counts only"},
      "billie_settings" => {modules: %w[ai_assistant], output: %w[agent_read_only monthly_token_limit monthly_spend_limit_micros managed_ai_enabled], units: "spend limit in micro-units of the billing currency"},
      "billie_memory" => {modules: %w[categories ai_assistant], output: %w[confirmed_rules by_category source matches version operation last_confirmed_on], units: "counts only"},
      "billie_command_capabilities" => {modules: %w[ai_assistant], output: %w[action_language module_catalog_version modules executable not_executable_modules confirm_in route proposed], units: "no amounts (proposed account fields keep the person's decimal strings)"},
      "billie_receivables_risk" => {modules: %w[receivables], output: %w[scope status as_of currency probability_label instructions invoices open_invoice_count matched
        customers model totals aging risk_levels missing_valuations risk_adjusted_forecast matched_invoice], units: "amounts in data.currency; probabilities are uncalibrated estimates unless probability_label is calibrated",
                                    condition: "Finance::Receivables.enabled? (offered only to unrestricted conversations)"}
    }.freeze

    # SmartCommand manifest action id prefix → module. Manifest actions carry no module of their own.
    MANIFEST_MODULES = {"transactions." => "transactions", "finance.spending" => "overview", "finance.income" => "overview", "finance.balance" => "accounts",
                        "categories." => "categories", "accounts." => "accounts", "app." => nil}.freeze

    # Agent capability tool ids that deliberately resolve to nothing, with the reason. The contract test fails on an
    # unmapped id that is not listed here, and on an entry here that has since been mapped (stale exemption).
    UNMAPPED_CAPABILITY_TOOLS = {
      "accounts.set_type" => "SmartCommand write without a Billie Command registry operation (Ai::CommandTools::SMART_WRITES maps it to []); " \
        "agents cannot change an account type until account.set_type is registered"
    }.freeze

    # Catalog modules without any financial tool, and why. coming_soon modules are exempt automatically.
    MODULE_EXEMPTIONS = {
      "data_management" => "navigation only: no generic import/export, purge or restore operation is exposed to commands or agents (BAIE_TOOL_COVERAGE.md, Data Management)",
      "tax_advisor" => "Tax Advisor is a coming-soon tab inside the built module; no tool until it has deterministic data",
      "tax_filing" => "Tax Filing is a coming-soon workflow; no tool until filing exists"
    }.freeze

    SURFACES = {
      "billie_command" => {
        entry_points: ["POST /app/command/v1/interpret (Finance::BillieCommandsController, session)", "POST /api/client/v1/commands/interpret (bearer; interpretation only for local-first clients)",
          "Ai::CommandTools → BillieCommand::Gateway#propose (agent proposals)"],
        authorization: "authenticated user from the session/bearer only; Execution::Validator admits registered commands whose module is enabled (Registry.available_for); " \
          "handlers read and write through services scoped to that user; executions are found with CommandExecution.owned_by(user)",
        idempotency: "request_id is unique per user (a repeated request replays its recorded state); a mutation is one CommandExecution (idempotency_key req:<request_id>) " \
          "confirmed under a row lock; confirming a committed execution replays its result; a changed plan or changed record versions reissue the preview (stale_preview)"
      },
      "agent_read" => {
        entry_points: ["Finance::AskBillie → Ai::Tools#call (Web assistant, client API, global Ask Billie)"],
        authorization: "Ai::Tools#verify_access! re-checks the Ask Billie financial permission before every call; the skill/capability allowlist bounds the tools; " \
          "Ai::FinancialReads.new(user) scopes every query to that user; selectors are type-checked before any row is read",
        idempotency: "stateless read; nothing is stored"
      },
      "agent_write" => {
        entry_points: ["Finance::AskBillie → Ai::Tools#call → Ai::CommandTools#call → BillieCommand::Gateway#propose / #interpret (System 2 off)"],
        authorization: "as billie_command, plus: offered only when the conversation is writable (not read_only, Ai::Preference#agent_read_only off); " \
          "an agent never confirms; Gateway#confirm refuses an agent-route execution once the person made agents read-only",
        idempotency: "each tool call is a new request (fresh request_id) and a separate preview; confirmation is idempotent per execution"
      },
      "manifest" => {
        entry_points: ["Ai::Tools#call → Finance::SmartCommand::Executor (reads)", "POST /app/command/execute (legacy, already-issued plans)"],
        authorization: "Finance::SmartCommand::Executor for the signed-in user (tenant from the controller); arguments validated against the person's own data",
        idempotency: "reads are stateless; legacy writes are not offered to agents"
      }
    }.freeze

    module_function

    def path = Rails.root.join(PATH)
    def json = JSON.pretty_generate(build) + "\n"
    def write! = File.write(path, json)
    def fresh? = File.exist?(path) && File.read(path) == json

    def build
      tools = command_contracts + agent_read_contracts + agent_write_contracts + manifest_contracts
      {
        about: "Generated by `bin/rails baie:tool_contracts` from BillieCommand::Registry, Ai::FinancialReads, Ai::CommandTools, Ai::Tools::CAPABILITIES, " \
          "config/smart_command/web-manifest.json and packages/shared-types/schema/module-catalog.json. Do not edit by hand.",
        schema_version: SCHEMA_VERSION,
        registry: {protocol: BillieCommand::Registry::PROTOCOL, schema_version: BillieCommand::Registry::SCHEMA_VERSION,
                   module_catalog_version: Finance::ModuleCatalog::SCHEMA.fetch("version"), manifest_version: manifest.fetch("version", nil)},
        effect_classes: {read: "reports stored records or aggregates", calc: "deterministic computation over stored records; nothing is stored",
                         simulate: "what-if from supplied inputs; stored state is untouched", navigate: "opens a page",
                         propose: "creates a preview only the person can confirm", mutate: "changes records after the person's confirmation",
                         legacy_mutate: "SmartCommand write kept for already-issued plans; not offered to agents"},
        surfaces: SURFACES,
        summary: summary(tools),
        tools: tools,
        capabilities: capabilities(tools),
        modules: modules(tools)
      }
    end

    # ------------------------------------------------------------------ billie_command

    def command_contracts
      desktop = BillieCommand::Intelligence::Capabilities.platforms.dig("desktop", "operations")
      BillieCommand::Registry::COMMANDS.map do |command|
        id = "command:#{command.id}"
        {
          id: id, surface: "billie_command", name: command.id, module: command.module_id, modules: [command.module_id].compact,
          effect: EFFECT_OVERRIDES.fetch(id) { command.read? ? "read" : "mutate" },
          risk: command.risk,
          input_schema: object_schema(command.params.map { |param| [param.name, command_param_schema(param)] }, command.required),
          output_shape: {kind: command.read? ? "card" : "preview_card_then_committed_card", card_types: card_types(command.handler)},
          decimal_units: command_units(command),
          owner_scope: "signed-in user; #{"record_id values are looked up within the user's own records only; " if command.params.any? { |p| p.type == "record_id" }}" \
            "#{"account references resolve among the user's accounts (EntityResolver); " if command.params.any? { |p| p.type == "account" }}never a body-supplied owner",
          authorization: "billie_command surface; module #{command.module_id || "none"} must be enabled",
          confirmation: BillieCommand::Execution::RiskPolicy.confirmation_for(command),
          idempotency: command.read? ? "read: request_id replay only" : "request_id + execution row lock; committed execution replays",
          undo: command.read? ? "n/a" : command.undo,
          clients: command.clients, desktop: desktop.dig(command.id, "local"),
          handler: "BillieCommand::Handlers::#{command.handler}",
          evidence: "app/services/billie_command/handlers/#{command.handler.underscore}.rb"
        }
      end
    end

    def command_param_schema(param)
      schema = case param.type
      when "decimal" then {type: "string", format: "decimal", pattern: "^[0-9]+(\\.[0-9]{1,2})?$"}
      when "integer" then {type: "integer", minimum: param.min, maximum: param.max}
      when "enum", "page" then {type: "string", enum: Array(param.values)}
      when "currency" then {type: "string", format: "iso4217"}
      when "date" then {type: "string", format: "date_or_relative", enum_relative: %w[today yesterday day_before_yesterday]}
      when "period" then {type: "string", format: "period", presets: BillieCommand::Registry::PERIODS}
      when "items" then {type: "array", maxItems: param.max, items: {"$ref" => "#/tools/command:transaction.create/input_schema"}}
      when "operations" then {type: "array", maxItems: param.max, format: "billie-actions/1 flattened operations"}
      when "record_id" then {type: "string", pattern: "^[0-9]{1,18}$"}
      else {type: "string", maxLength: param.max}
      end
      schema.merge("x-billie-type": param.type, description: param.description).compact
    end

    def command_units(command)
      decimals = command.params.select { |p| p.type == "decimal" }.to_h do |param|
        unit = if "#{param.name} #{param.description}".match?(/percent|rate/i) then "percent (decimal string)"
        else "money: positive decimal string, at most 2 decimals, in the `currency` parameter when given, else the account's or book's base currency"
        end
        [param.name, unit]
      end
      integers = command.params.select { |p| p.type == "integer" }.to_h do |param|
        [param.name, case param.name
                     when /months\z/ then "months"
                     when /days\z/ then "days"
                     when /year\z/ then "calendar year"
                     when /percent\z/ then "percent (integer)"
                     else "count"
                     end]
      end
      {input: decimals.merge(integers), output: command.read? ? "card amounts are 2-decimal strings (BillieCommand::Values.money) in the card's currency" : "preview changes show before/after as display strings"}
    end

    # Card types a handler emits, read from its source (`type: "..."` literals) so a new card kind shows up here.
    def card_types(handler)
      file = Rails.root.join("app/services/billie_command/handlers/#{handler.underscore}.rb")
      return [] unless file.exist?
      file.read.scan(/\btype: "([a-z_]+)"/).flatten.uniq.sort
    end

    # ------------------------------------------------------------------ agent_read

    def agent_read_contracts
      definitions = [[Ai::Tools::SUMMARY_TOOL, {properties: {}}]] + Ai::FinancialReads::TOOLS.keys.map { |name| [name, Ai::FinancialReads::PARAMETERS.fetch(name, Ai::FinancialReads::EMPTY_PARAMETERS)] }
      definitions.map do |name, parameters|
        semantics = READS.fetch(name) { raise KeyError, "#{name} has no READS entry in Baie::ToolContracts" }
        id = "agent_read:#{name}"
        properties = parameters.fetch(:properties)
        {
          id: id, surface: "agent_read", name: name, module: semantics[:modules].first, modules: semantics[:modules],
          effect: EFFECT_OVERRIDES.fetch(id, "read"), risk: "read",
          input_schema: {type: "object", properties: properties.deep_stringify_keys, required: Array(parameters[:required]), additionalProperties: false},
          output_shape: {kind: "data", keys: semantics[:output], delegated: semantics[:delegated]}.compact,
          decimal_units: {output: semantics[:units]},
          owner_scope: "Ai::FinancialReads.new(user): every query starts from the signed-in user's records#{"; id selectors filter within that scope and never widen it" if properties.keys.any? { |k| k.to_s.end_with?("_id") }}",
          authorization: "agent_read surface#{"; #{semantics[:condition]}" if semantics[:condition]}",
          confirmation: "none", idempotency: "stateless read", undo: "n/a",
          capabilities: capability_keys_for(name),
          evidence: (name == Ai::Tools::SUMMARY_TOOL) ? "app/services/finance/insight_chat.rb (aggregate_data)" : "app/services/ai/financial_reads.rb (#{Ai::FinancialReads::TOOLS.fetch(name).last})"
        }
      end
    end

    # ------------------------------------------------------------------ agent_write

    def agent_write_contracts
      allowed = Ai::Tools::CAPABILITIES.values.flat_map { |capability| Array(capability[:tools]) }.uniq
      commands = Ai::CommandTools.writes_for(allowed, capabilities: Ai::Tools::CAPABILITIES.keys)
      schema = Ai::CommandTools.allocate
      structured = commands.map do |command|
        name = Ai::CommandTools.tool_name(command.id)
        {
          id: "agent_write:#{name}", surface: "agent_write", name: name, module: command.module_id, modules: [command.module_id].compact,
          effect: "propose", risk: command.risk, maps_to: "command:#{command.id}",
          input_schema: object_schema(command.params.map { |param| [param.name, schema.send(:schema_for, param)] }, command.required),
          output_shape: {kind: "proposal", keys: %w[status summary note], statuses: %w[proposed needs_information rejected]},
          decimal_units: {input: "decimal parameters are strings exactly as stated (numbers are converted with to_s, then validated as for the command)"},
          owner_scope: "the conversation's signed-in user (Gateway#propose with user:)",
          authorization: "agent_write surface; reachable through capabilities #{agent_write_capabilities(command.id).join(", ")}",
          confirmation: "person: #{BillieCommand::Execution::RiskPolicy.confirmation_for(command)} (POST /app/command/v1/executions/:id/confirm with the one-time token; the token never reaches the model)",
          idempotency: "new preview per call; confirmation idempotent per execution", undo: command.undo,
          evidence: "app/services/ai/command_tools.rb"
        }
      end
      text = {
        id: "agent_write:#{Ai::CommandTools::TEXT_TOOL}", surface: "agent_write", name: Ai::CommandTools::TEXT_TOOL, module: nil, modules: [],
        effect: "propose", risk: "varies", maps_to: "command:* (deterministic layers only: Intent Router, conversation, System 1; System 2 off)",
        input_schema: {type: "object", properties: {"text" => {type: "string", maxLength: BillieCommand::Protocol::MAX_INPUT}}, required: %w[text], additionalProperties: false},
        output_shape: {kind: "proposal_or_answer", keys: %w[status summary note question fields cards code], statuses: %w[proposed needs_information answered rejected]},
        decimal_units: {input: "the person's own words"}, owner_scope: "the conversation's signed-in user",
        authorization: "agent_write surface; offered whenever the conversation is writable and at least one write is allowed",
        confirmation: "person, per the routed command's risk", idempotency: "new request per call", undo: "per routed command",
        evidence: "app/services/ai/command_tools.rb"
      }
      structured + [text]
    end

    def agent_write_capabilities(command_id)
      Ai::Tools::CAPABILITIES.filter_map do |key, capability|
        key if Ai::CommandTools.writes_for(Array(capability[:tools]), capabilities: [key]).any? { |command| command.id == command_id }
      end
    end

    # ------------------------------------------------------------------ manifest

    def manifest = @manifest ||= JSON.parse(Rails.root.join("config/smart_command/web-manifest.json").read)

    def manifest_contracts
      schema = Ai::Tools.allocate
      agent_tools = Ai::Tools::CAPABILITIES.values.flat_map { |capability| Array(capability[:tools]) }.to_set
      manifest.fetch("actions").map do |action|
        id = "manifest:#{action["id"]}"
        read = action["risk"] == "none"
        mod = MANIFEST_MODULES.find { |prefix, _| action["id"].start_with?(prefix) }&.last
        params = Array(action["params"])
        {
          id: id, surface: "manifest", name: Ai::Tools.tool_name(action["id"]), module: mod, modules: [mod].compact,
          effect: EFFECT_OVERRIDES.fetch(id) { read ? "read" : "legacy_mutate" }, risk: action["risk"],
          maps_to: (read ? nil : Ai::CommandTools::SMART_WRITES.fetch(action["id"], []).map { |command_id| "command:#{command_id}" }),
          agent_exposed: read && agent_tools.include?(action["id"]),
          input_schema: object_schema(params.map { |param| [param["name"], schema.send(:schema_for, param)] }, params.select { |p| p["required"] }.map { |p| p["name"] }),
          output_shape: {kind: "executor_outcome", keys: %w[status summary data code]},
          decimal_units: {input: (params.any? { |p| p["type"] == "money" }) ? "money params are integer minor units (amountMinor) with a comparator" : "none",
                          output: "executor summaries are formatted money strings; data totals are decimal strings in the profile currency"},
          owner_scope: "Finance::SmartCommand::Executor tenant = signed-in user",
          authorization: "manifest surface", confirmation: read ? "none" : "legacy executor preview; not offered to agents",
          idempotency: read ? "stateless read" : "legacy plan id", undo: if read
                                                                           "n/a"
                                                                         else
                                                                           (action["undoable"] ? "reversible" : "none")
                                                                         end,
          evidence: "config/smart_command/web-manifest.json"
        }.compact
      end
    end

    # ------------------------------------------------------------------ capabilities and modules

    def capability_keys_for(tool) = Ai::Tools::CAPABILITIES.filter_map { |key, capability| key if Array(capability[:tools]).include?(tool) }

    # Each advertised Agent Capabilities entry → the contracts its tool ids actually reach.
    def capabilities(tools)
      by_id = tools.index_by { |tool| tool[:id] }
      Ai::Tools::CAPABILITIES.map do |key, capability|
        resolved = Array(capability[:tools]).map do |tool|
          targets = resolve_capability_tool(tool, by_id)
          {tool: tool, maps_to: targets}
        end
        writes = Ai::CommandTools::CAPABILITY_WRITES.fetch(key, []).map { |command_id| "agent_write:#{Ai::CommandTools.tool_name(command_id)}" }.select { |id| by_id.key?(id) }
        {id: key, status: capability[:status], skills: Ai::Skills::CAPABILITIES.select { |_skill, cap| cap == key }.keys,
         tools: resolved, extra_writes: writes,
         unmapped: resolved.select { |row| row[:maps_to].empty? }.map { |row| row[:tool] }}
      end
    end

    def resolve_capability_tool(tool, by_id)
      return ["agent_read:#{tool}"] if by_id.key?("agent_read:#{tool}")
      if (writes = Ai::CommandTools::SMART_WRITES[tool])
        return writes.map { |command_id| "agent_write:#{Ai::CommandTools.tool_name(command_id)}" }.select { |id| by_id.key?(id) }
      end
      manifest_tool = by_id["manifest:#{tool}"]
      return [manifest_tool[:id]] if manifest_tool && manifest_tool[:effect] == "read"
      []
    end

    def modules(tools)
      Finance::ModuleCatalog::SCHEMA.fetch("modules").map do |entry|
        id = entry.fetch("id")
        ids = tools.select { |tool| tool[:modules].include?(id) && tool[:effect] != "navigate" }.map { |tool| tool[:id] }
        availability = entry.fetch("availability")
        exemption = if ids.empty?
          MODULE_EXEMPTIONS[id] || ("coming_soon on every surface" if availability.values.all?("coming_soon"))
        end
        {id: id, availability: availability, tool_count: ids.size,
         by_effect: tools.select { |tool| ids.include?(tool[:id]) }.group_by { |tool| tool[:effect] }.transform_values(&:size).sort.to_h,
         tools: ids, exemption: exemption}.compact
      end
    end

    def summary(tools)
      {total: tools.size, by_surface: tools.group_by { |t| t[:surface] }.transform_values(&:size).sort.to_h,
       by_effect: tools.group_by { |t| t[:effect] }.transform_values(&:size).sort.to_h,
       registry_mutations_not_offered_to_agents: tools.select { |t| t[:surface] == "billie_command" && t[:effect] == "mutate" }.map { |t| t[:name] } -
         tools.select { |t| t[:surface] == "agent_write" }.filter_map { |t| t[:maps_to].to_s.delete_prefix("command:").presence }}
    end

    def object_schema(properties, required)
      {type: "object", properties: properties.to_h.transform_keys(&:to_s), required: required, additionalProperties: false}
    end
  end
end
