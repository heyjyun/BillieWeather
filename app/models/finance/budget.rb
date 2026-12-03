module Finance
  # A spending limit per month or year (预算): the total, one category (with its children) or one project.
  class Budget < ActiveRecord::Base
    self.table_name = "finance_budgets"

    belongs_to :user
    belongs_to :project, class_name: "Finance::Project", optional: true

    has_many :allocations, -> { order(:position, :id) }, class_name: "Finance::BudgetAllocation", inverse_of: :budget
    has_one :goal, class_name: "Finance::BudgetGoal", inverse_of: :budget
    has_many :revisions, -> { order(id: :desc) }, class_name: "Finance::BudgetRevision", inverse_of: :budget

    TRANSITIONS = {
      "draft" => %w[scheduled active archived], "scheduled" => %w[active archived],
      "active" => %w[paused completed archived], "paused" => %w[active archived],
      "completed" => %w[archived], "archived" => []
    }.freeze

    validates :period, inclusion: {in: Domain::BUDGET_PERIODS}
    validates :amount, numericality: {greater_than: 0, less_than: 10**13}
    validates :alert_percent, numericality: {only_integer: true, in: 1..100}
    validate :one_scope
    validate :same_owner

    def scope_label
      return project.name if project
      category.presence
    end

    def status_on(on, month_start:, tree:)
      from, to = Domain.period_bounds(on, period, month_start)
      entries = Transaction.included.expense_kind.where(user_id: user_id, booked_on: from..to)
      entries = entries.where(category: tree.with_children(category)) if category.present?
      entries = entries.where(project_id: project_id) if project_id
      values = Fx::LedgerValues.new(currency: user.finance_profile&.currency || "USD")
      spent = -values.sum(entries)
      Domain.budget_status(spent, amount, alert_percent).merge(from: from, to: to, missing: values.missing_ids.size)
    end

    private

    def one_scope
      errors.add(:base, :one_scope) if category.present? && project_id.present?
    end

    def same_owner
      errors.add(:project, :same_owner) if project && project.user_id != user_id
    end
  end
end
