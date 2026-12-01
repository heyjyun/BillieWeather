module BillieCommand
  module Execution
    # Server-controlled risk and confirmation (docs/architecture/billie-command.md §Risk).
    #   read   → runs directly
    #   low    → preview + confirm (DIRECT_EXECUTION is empty until a direct-execution policy is validated)
    #   medium → preview + confirm
    #   high   → preview + explicit confirm (the person ticks an acknowledgement; the server checks it)
    # A plan's own fields (model confidence, client hints) never change this.
    module RiskPolicy
      ORDER = %w[read low medium high].freeze
      # Commands allowed to skip confirmation once Phase 8 validates them. Deliberately empty.
      DIRECT_EXECUTION = [].freeze

      module_function

      def confirmation_for(command)
        implied = case command.risk
        when "read" then "none"
        when "high" then "explicit"
        else (DIRECT_EXECUTION.include?(command.id) ? "none" : "confirm")
        end
        requested = command.confirmation
        levels = %w[none confirm explicit]
        (requested && levels.index(requested) > levels.index(implied)) ? requested : implied
      end

      # The highest risk among the steps decides the whole plan.
      def plan_risk(commands)
        commands.map(&:risk).max_by { |risk| ORDER.index(risk) } || "read"
      end

      def plan_confirmation(commands)
        levels = %w[none confirm explicit]
        commands.map { |command| confirmation_for(command) }.max_by { |level| levels.index(level) } || "none"
      end
    end
  end
end
