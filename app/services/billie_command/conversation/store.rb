module BillieCommand
  module Conversation
    # Reads and writes the structured discourse state of one conversation (BillieCommand::Turn). Scoped to the signed-in
    # person: a conversation id from the client is only a key within that person's own turns.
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
        @turns ||= Turn.where(user_id: @user.id, conversation_id: @conversation_id).where("expires_at > ?", @now).order(position: :desc).limit(WINDOW).to_a
      end

      def previous = turns.first

      # The newest answer with an amount (what "这个数" / "that" refers to).
      def last_answer
        turns.each { |turn| Array(turn.facts["answers"]).reverse_each { |answer| return answer if answer["amount"].present? } }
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

      def record!(request:, kind:, facts:)
        return unless active?
        Turn.where(user_id: @user.id).where("expires_at <= ?", @now).delete_all
        position = Turn.where(user_id: @user.id, conversation_id: @conversation_id).maximum(:position).to_i + 1
        Turn.create!(user_id: @user.id, conversation_id: @conversation_id, command_request: request, position: position,
          kind: Turn::KINDS.include?(kind) ? kind : "OTHER", facts: facts.compact, expires_at: @now + Turn::TTL)
      rescue ActiveRecord::ActiveRecordError => error
        Rails.logger.warn("[billie_command] turn not recorded: #{error.class}")
        nil
      end

      # A read card → the facts a follow-up may refer to (no free text).
      def self.answer_facts(card)
        card = card.to_h.with_indifferent_access
        {"intent" => card[:intent], "metric" => card[:metric], "category" => card[:category], "period" => card[:period]&.to_h&.slice("preset", "from", "to", :preset, :from, :to),
         "amount" => card[:amount], "currency" => card[:currency]}.compact
      end
    end
  end
end
