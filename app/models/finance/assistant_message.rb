module Finance
  # One turn of the global Ask Billie conversation (docs/architecture/ask-billie-global.md).
  # Owner-scoped: always read through user.finance_assistant_messages. Removed by "Delete my
  # financial data" (Finance::DataDeletion) and account deletion. Prompts sent to the provider are
  # rebuilt from these rows on the server; the browser never supplies earlier turns.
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

    def as_json(*) = {id: id, role: role, content: content, page: page, financial_context: financial_context, provider: provider, created_at: created_at.iso8601}.merge(role == "assistant" ? {layout: BillieResponse.layout} : {})
  end
end
