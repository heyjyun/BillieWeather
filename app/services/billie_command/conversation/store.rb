module BillieCommand
  module Conversation
    # Reads and writes the structured discourse state of one conversation (BillieCommand::Turn). Scoped to the signed-in
    # person: a conversation id from the client is only a key within that person's own turns, so another person's id
    # (or a guessed one) reads nothing. Only live turns of the person's current finance data epoch are read (see Turn).
    class Store
      WINDOW = 8

      attr_reader :conversation_id

      def initialize(user, conversation_id, now: Time.current)
        @user = user
        @conversation_id = conversation_id.to_s.match?(Protocol::UUID) ? conversation_id.to_s.downcase : nil
        @now = now
      end

      def active? = !@conversation_id.nil?

      # Most recent first.
      def turns
        return [] unless active?
        @turns ||= begin
          epoch = Turn.epoch_for(@user.id)
          rows = epoch ? scope.live(@now).order(position: :desc).limit(WINDOW).to_a : []
          rows.select { |turn| turn.facts["epoch"] == epoch }
        end
      end

      def previous = turns.first

      # The answer "这个数" / "that" refers to: the newest answer, and only the newest. An answer without an amount
      # (incomplete because of unvalued foreign rows) is returned as it is, so the caller asks instead of silently
      # falling back to an older amount.
      def last_answer
        turns.each { |turn| return Array(turn.facts["answers"]).last if Array(turn.facts["answers"]).any? }
        nil
      end

      def last_read_steps
        turns.find { |turn| Array(turn.facts["read_steps"]).any? }&.facts&.dig("read_steps")
      end

      # The preview of this conversation that is still awaiting confirmation, with its execution.
      def pending
        turns.each do |turn|
          id = turn.facts.dig("pending", "execution_id")
          next unless id
          execution = CommandExecution.owned_by(@user).find_by(id: id)
          return [turn.facts["pending"], execution] if execution&.status == "awaiting_confirmation" && execution.expires_at > @now
        end
        nil
      end

      # Positions are unique per conversation; two requests of one conversation racing for the same position retry once
      # with the next one, so neither turn is lost.
      def record!(request:, kind:, facts:)
        return unless active?
        epoch = Turn.epoch_for(@user.id) or return nil
        Turn.where(user_id: @user.id).where("expires_at <= ?", @now).delete_all
        attempts = 0
        begin
          attempts += 1
          position = scope.maximum(:position).to_i + 1
          Turn.transaction(requires_new: true) do
            Turn.create!(user_id: @user.id, conversation_id: @conversation_id, command_request: request, position: position,
              kind: Turn::KINDS.include?(kind) ? kind : "OTHER", facts: facts.compact.merge("epoch" => epoch), expires_at: @now + Turn.ttl)
          end
        rescue ActiveRecord::RecordNotUnique
          retry if attempts < 3
          nil
        end
      rescue ActiveRecord::ActiveRecordError => error
        Rails.logger.warn("[billie_command] turn not recorded: #{error.class}")
        nil
      ensure
        @turns = nil
      end

      # "Start a new conversation": forget everything this conversation established and cancel the preview it left
      # awaiting confirmation (a reset conversation leaves nothing that can still be confirmed). Returns
      # {turns_deleted:, previews_cancelled:}.
      def reset!
        return {turns_deleted: 0, previews_cancelled: 0} unless active?
        ids = scope.pluck(:facts).filter_map { |facts| facts.dig("pending", "execution_id") }
        cancelled = 0
        deleted = 0
        Turn.transaction do
          CommandExecution.owned_by(@user).where(id: ids, status: "awaiting_confirmation").lock.each do |execution|
            execution.update!(status: "cancelled")
            cancelled += 1
          end
          deleted = scope.delete_all
        end
        @turns = nil
        {turns_deleted: deleted, previews_cancelled: cancelled}
      end

      # A read card → the facts a follow-up may refer to (no free text: a merchant filter is kept as a flag, so a later
      # budget is not mistaken for the whole category).
      def self.answer_facts(card)
        card = card.to_h.with_indifferent_access
        {"intent" => card[:intent], "metric" => card[:metric], "category" => card[:category], "filtered" => (card[:query].present? || nil),
         "period" => card[:period]&.to_h&.slice("preset", "from", "to", :preset, :from, :to)&.stringify_keys,
         "amount" => card[:amount], "currency" => card[:currency]}.compact
      end

      private

      def scope = Turn.where(user_id: @user.id, conversation_id: @conversation_id)
    end
  end
end
