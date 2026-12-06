module Finance
  # Ask Billie conversation history: server-side, owner-scoped and book-scoped storage of every turn
  # (docs/architecture/conversation-history.md). The website and the apps read and write it; the apps may cache it.
  #
  # Book scope: every turn belongs to exactly one book. nil is the website ledger's conversation; an app's local
  # book is "book:<book_uuid>" (the book_uuid setting inside the local database). A book's turns never appear in
  # another book, and nothing here crosses users.
  #
  # What is stored: the person's question, Billie's final answer, and the validated billie-response/1 blocks
  # (Finance::BillieResponse: tables, forecast cards, sources, notices, disclaimers, proposal records, clarification
  # options), with the request id of a retried attempt. Never stored: model reasoning, tool transcripts, prompts,
  # confirmation tokens, credentials or provider payloads.
  module ConversationHistory
    BOOK_UUID = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/
    PAGE = 40
    EXPORT_LIMIT = 5000

    module_function

    # "book:<uuid>" for an app's local book id, nil for an invalid one (the caller refuses the request).
    def book_key(book_uuid)
      "book:#{book_uuid.downcase}" if book_uuid.is_a?(String) && book_uuid.match?(BOOK_UUID)
    end

    def scope(user, book_key) = user.finance_assistant_messages.where(book_key: book_key)

    # The latest turns of one book, oldest first, re-validated for the reader's current access.
    def page(user, book_key:, financial_access:, ratings: {}, limit: PAGE)
      scope(user, book_key).recent(limit).map do |message|
        message.history_json(financial_access: financial_access).merge(rating: ratings[message.id.to_s])
      end
    end

    # Right to erasure: one book's conversation, or one turn of it ("correct" by removing it).
    def delete_book!(user, book_key)
      user.with_lock do
        ids = scope(user, book_key).pluck(:id)
        forget_ratings(user, ids)
        scope(user, book_key).where(id: ids).delete_all
      end
    end

    def delete_message!(user, id, book_key:)
      user.with_lock do
        message = scope(user, book_key).find(id)
        forget_ratings(user, [message.id])
        message.delete
        1
      end
    end

    # Right of access: every book's conversation, as stored for this person (financial blocks are the person's own
    # data, so the export does not depend on the Ask Billie permission). No request ids or internal keys.
    def export(user)
      messages = user.finance_assistant_messages.chronological.limit(EXPORT_LIMIT).to_a
      {format: "billieweather-ask-billie-history/1", exported_at: Time.current.iso8601,
       conversations: messages.group_by(&:book_key).map do |key, rows|
         {book: key.nil? ? "website" : key.delete_prefix("book:"),
          messages: rows.map do |message|
            entry = message.as_json.except(:layout)
            next entry unless message.role == "assistant"
            entry.merge(response: BillieResponse.present(message.response_artifact, user: user, financial_access: true, financial_context: message.financial_context))
          end}
       end}
    end

    # Internal only (no client endpoint): earlier turns of one book that mention the query's words, newest first,
    # for Personal Memory recall (docs/architecture/conversation-history.md#internal-recall). Turns that used
    # financial data are returned only while financial_access is true. Text only; never blocks or artifacts.
    def recall(user:, book_key:, query:, financial_access:, limit: 5)
      words = query.to_s.downcase.scan(/[[:alnum:]]{3,}/).uniq.first(8)
      return [] if words.empty?
      relation = scope(user, book_key)
      relation = relation.where(financial_context: false) unless financial_access == true
      condition = words.map { "content ILIKE ?" }.join(" OR ")
      relation.where(condition, *words.map { |word| "%#{ActiveRecord::Base.sanitize_sql_like(word)}%" })
        .order(created_at: :desc, id: :desc).limit(limit.clamp(1, 20))
        .map { |message| {id: message.id, role: message.role, content: message.content, created_at: message.created_at.iso8601} }
    end

    def forget_ratings(user, ids)
      profile = Profile.find_by(user: user)
      return unless profile&.assistant_state&.key?(MessageRating::KEY)
      profile.with_lock do
        ratings = profile.assistant_state.fetch(MessageRating::KEY, {}).except(*ids.map(&:to_s))
        profile.update!(assistant_state: profile.assistant_state.merge(MessageRating::KEY => ratings))
      end
    end
  end
end
