module BillieCommand
  module Observability
    # Builds the command events (docs/architecture/billie-command.md §Events) and hands them to a sink
    # (the SSE writer in the controller, or an array in tests and JSON responses). Events are emitted
    # when the stage they name has actually happened; their order is the order of `sequence`.
    #
    #   {event:, request_id:, execution_id:, sequence:, at:, status:, message_key:, params:, payload:}
    #
    # params carry only display-safe values (codes, intents, counts); payload carries the typed result
    # cards. Never: prompts, model output, credentials, SQL, stack traces.
    class EventStream
      NAMES = %w[command.received intent.classified intent.resolving intent.resolved parameters.resolved entities.resolved command.validating
        command.clarification_required command.confirmation_required command.executing command.committed command.completed
        command.failed command.cancelled command.undone command.recovered].freeze

      attr_reader :log

      def initialize(&sink)
        @sink = sink
        @sequence = 0
        @log = []
        @ids = {}
      end

      def bind(request_id: nil, execution_id: nil)
        @ids[:request_id] = request_id if request_id
        @ids[:execution_id] = execution_id if execution_id
      end

      def emit(name, status:, execution_id: nil, params: {}, payload: nil)
        raise ArgumentError, "unknown event #{name}" unless NAMES.include?(name)
        bind(execution_id: execution_id) if execution_id
        @sequence += 1
        event = {event: name, request_id: @ids[:request_id], execution_id: @ids[:execution_id], sequence: @sequence, at: Time.current.utc.iso8601(3),
                 status: status, message_key: "billie_command.events.#{name.delete_prefix("command.").tr(".", "_")}", params: params.compact, payload: payload}.compact
        @log << event
        @sink&.call(event)
        event
      end

      def last = @log.last
    end
  end
end
