module Finance
  # One turn of the global Ask Billie conversation (docs/architecture/ask-billie-global.md).
  # Owner-scoped: always read through user.finance_assistant_messages. Removed by "Delete my
  # financial data" (Finance::DataDeletion) and account deletion. Prompts sent to the provider are
  # rebuilt from these rows on the server; the browser never supplies earlier turns.
  #
  # response_artifact holds the validated billie-response/1 blocks of an assistant turn (Finance::BillieResponse).
  # It is never sent as stored: #history_json re-validates it for the current reader.
  class AssistantMessage < ActiveRecord::Base
    self.table_name = "finance_assistant_messages"

    ROLES = %w[user assistant].freeze
    MAX_LENGTH = 8000
    HISTORY = 12

    belongs_to :user

    validates :role, inclusion: {in: ROLES}
    validates :content, presence: true, length: {maximum: MAX_LENGTH}
    validates :page, length: {maximum: 40}
    validates :provider, length: {maximum: 120}

    scope :chronological, -> { order(:created_at, :id) }

    # The latest turns, oldest first, for the provider and the panel.
    def self.recent(limit = HISTORY) = chronological.reverse_order.limit(limit).to_a.reverse

    # The assistant turn already stored for this client request id (a retried request), or nil.
    def self.for_request(request_id)
      return unless request_id.to_s.match?(BillieResponse::UUID)
      where(role: "assistant").where("response_artifact ->> 'request_id' = ?", request_id).where(created_at: 1.day.ago..).order(:id).last
    end

    # financial_access: the reader's current financial-data access (permission and a tool-capable route).
    def history_json(financial_access:)
      message = as_json
      return message unless role == "assistant"
      message = message.merge(response: BillieResponse.present(response_artifact, user: user, financial_access: financial_access, financial_context: financial_context))
      return message unless financial_access && financial_context
      summary = BillieResponse.stored_monthly(response_artifact)
      return message unless summary
      # Kept for clients that render the reference layout (billie-response/1 before structured blocks).
      message.merge(monthly_summary: summary, layout: BillieResponse.layout(monthly_summary: summary))
    end

    def as_json(*) = {id: id, role: role, content: content, page: page, financial_context: financial_context, provider: provider, created_at: created_at.iso8601}.merge((role == "assistant") ? {layout: BillieResponse.layout} : {})
  end
end
