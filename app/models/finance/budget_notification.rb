module Finance
  # One budget notification event (Budget spec §18). Unique (user_id, dedupe_key): the same underlying event
  # (this budget, this period, this threshold) is stored, and so shown, once. Table: finance_budget_notifications
  # (docs/handoff/budget-engine/migrations).
  class BudgetNotification < ActiveRecord::Base
    self.table_name = "finance_budget_notifications"

    belongs_to :user
    belongs_to :budget, class_name: "Finance::Budget"

    validates :kind, inclusion: {in: Domain::BUDGET_NOTIFICATION_KINDS}
    validates :dedupe_key, presence: true, length: {maximum: 200}
    validate :same_owner

    scope :unread, -> { where(read_at: nil, dismissed_at: nil) }

    def self.available? = connection.data_source_exists?(table_name)

    private

    def same_owner
      errors.add(:budget, :invalid) if budget && budget.user_id != user_id
    end
  end
end
