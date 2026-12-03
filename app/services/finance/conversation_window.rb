module Finance
  # Callers filter by owner and permission before passing any turns here. Keep the newest
  # contiguous conversation suffix and drop orphaned replies when a boundary splits a turn.
  module ConversationWindow
    MAX_BYTES = 16_000

    def self.call(messages)
      bytes = 0
      recent = messages.last(InsightChat::MAX_TURNS).reverse.take_while do |message|
        bytes += message.fetch(:content).bytesize
        bytes <= MAX_BYTES
      end
      recent.reverse.drop_while { |message| message[:role] != "user" }
    end
  end
end
