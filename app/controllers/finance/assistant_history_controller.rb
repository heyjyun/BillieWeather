module Finance
  # Rights of access and erasure over the person's Ask Billie conversation history
  # (Finance::ConversationHistory). Inherits the panel's guards: feature flag (404), signed-in person, Explore Demo
  # refused, no-store. Every read and delete goes through user.finance_assistant_messages; another person's id is a 404.
  class AssistantHistoryController < AssistantController
    # GET: every book's conversation as a JSON download.
    def export
      payload = ConversationHistory.export(current_user)
      send_data JSON.pretty_generate(payload), type: "application/json", disposition: "attachment",
        filename: "billieweather-ask-billie-history-#{Date.current.iso8601}.json"
    end

    # DELETE history/messages/:id[?book=<book uuid>]: one turn of the website conversation, or of the named app book.
    def destroy_message
      key = params[:book].present? ? ConversationHistory.book_key(params[:book]) : nil
      return render(json: {error: "invalid_book"}, status: :unprocessable_entity) if params[:book].present? && key.nil?
      render json: {deleted: ConversationHistory.delete_message!(current_user, params[:id], book_key: key)}
    rescue ActiveRecord::RecordNotFound
      head :not_found
    end

    # DELETE history: the whole history, every book.
    def destroy_all
      render json: {deleted: MessageRating.clear_history!(current_user)}
    end
  end
end
