module BillieCommand
  module SystemTwo
    # Dynamic Prompt Compiler (docs/architecture/billie-command.md §System 2).
    #   A  stable core instructions (versioned, cache-friendly: identical prefix for every request)
    #   B  relevant command definitions (ToolSelector)
    #   C  trusted runtime context (date, time zone, locale, base currency, page, modules)
    #   D  minimal entities (opaque account refs + names, category names)
    #   E  the person's input, as data in its own message, never inside the instructions
    module PromptCompiler
      VERSION = Ai::InstructionRegistry.active("command_plan").version

      CORE = Ai::InstructionRegistry.active("command_plan").text.sub("{{periods}}", Registry::PERIODS.join(", ")).freeze

      PARAM = {type: "object", additionalProperties: false, required: %w[name value], properties: {name: {type: "string"}, value: {type: "string"}}}.freeze
      SCHEMA = {
        name: "billie_command_plan",
        schema: {
          type: "object", additionalProperties: false, required: %w[kind steps question reason],
          properties: {
            kind: {type: "string", enum: Protocol::KINDS},
            question: {type: "string"},
            reason: {type: "string"},
            steps: {type: "array", maxItems: Protocol::MAX_STEPS, items: {
              type: "object", additionalProperties: false, required: %w[intent parameters items missing_fields ambiguities],
              properties: {
                intent: {type: "string"},
                parameters: {type: "array", items: PARAM},
                items: {type: "array", items: {type: "array", items: PARAM}},
                missing_fields: {type: "array", items: {type: "string"}},
                ambiguities: {type: "array", items: {type: "string"}}
              }
            }}
          }
        }
      }.freeze

      Compiled = Data.define(:instructions, :message, :command_ids, :fallback)

      module_function

      def compile(input:, context:, user:, full: false)
        available = Registry.available_for(user)
        commands, fallback = full ? [available, true] : ToolSelector.select(input, available)
        runtime = {
          today: context.today.iso8601, weekday: context.today.strftime("%A"), time_zone: context.time_zone, locale: context.locale,
          base_currency: context.base_currency, current_page: context.current_page, modules: context.modules
        }.compact
        instructions = [
          CORE,
          "COMMANDS:\n#{JSON.generate(commands.map { |command| Registry.compact(command) })}",
          "CONTEXT:\n#{JSON.generate(runtime)}"
        ].join("\n\n")
        # Layer E: the input as data, in its own message.
        terms = input.unicode_normalize(:nfkc).downcase
        relevant = lambda do |name|
          words = name.to_s.unicode_normalize(:nfkc).downcase.scan(/[[:alnum:]]+/)
          words.any? { |word| word.length >= 2 && terms.include?(word) }
        end
        accounts = context.accounts.select { |account| relevant.call(account[:name]) }.first(12)
        categories = context.categories.select { |name| relevant.call(name) }.first(20)
        message = JSON.generate({user_request: input, accounts: accounts, categories: categories})
        Compiled.new(instructions: instructions, message: message, command_ids: commands.map(&:id), fallback: fallback)
      end
    end
  end
end
