module BillieCommand
  module Handlers
    # Contract of every command handler. Handlers are the only code that reads or writes financial
    # records for a command, and they do it exclusively through BillieWeather's own services
    # (Finance::Ledger, Finance::Budget, Finance::SmartCommand handlers, Finance::Fx, ...), scoped to @user.
    #
    # Read handlers implement  #run(step)               → Outcome (card)
    # Mutation handlers:       #prepare(step, lock:)    → Outcome (preview card, operations, versions)
    #                          #execute(prepared)       → Outcome (card of the saved records, undo payload)
    #                          #undo(payload)           → card; raises Conflict when records changed since
    # Any of them may return an Outcome with clarifications instead (missing/ambiguous/invalid fields).
    class Base
      Outcome = Data.define(:card, :operations, :versions, :clarifications, :undo, :data, :notes) do
        def initialize(card: nil, operations: [], versions: {}, clarifications: [], undo: nil, data: {}, notes: []) = super
        def clarify? = clarifications.any?
      end

      class Conflict < StandardError; end

      class Refused < StandardError
        attr_reader :code

        def initialize(code)
          @code = code
          super
        end
      end

      def initialize(user:, context:, resolver:, urls:)
        @user = user
        @context = context
        @resolver = resolver
        @urls = urls
      end

      # Where the plan came from: "agent" for steps an AI agent proposed (Gateway#propose). Handlers apply the agent
      # safeguards the legacy executor had (e.g. an agent never overrides a category the person set or locked).
      attr_writer :origin
      def agent? = @origin == "agent"

      private

      attr_reader :user, :context, :resolver

      def today = context.today
      def base_currency = context.base_currency
      def money(amount) = Values.money(amount)
      def url(name, **params) = @urls.call(name, **params)

      def clarification(field, code, options: [], value: nil)
        {field: field, code: code, options: options.first(50), value: value}.compact
      end

      def account_label(account) = account.display_name.to_s

      def category_label(name) = Finance::DefaultCategories.label(name)

      # The version used to bind a confirmation (and an undo) to the records it saw: a digest of the
      # record's stored attributes, so any change, even within the same timestamp, is detected.
      def version_of(record)
        Digest::SHA256.hexdigest(record.attributes.sort.to_h.to_json).first(32)
      end

      def period_card(period)
        return nil unless period
        from, to, preset = period
        {preset: preset, from: from&.iso8601, to: to&.iso8601}
      end

      def ledger = @ledger ||= Finance::Ledger.new(user)

      # Ledger validation codes → a clarification about the field that caused it, or a refusal.
      def ledger_refusal(error)
        code = Array(error.codes).first.to_s
        raise Refused, (code.presence || "invalid_entry")
      end
    end
  end
end
