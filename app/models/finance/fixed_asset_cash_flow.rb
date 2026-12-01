module Finance
  # An expected, repeating income or cost of an asset (rent, insurance, property tax, maintenance, loan
  # payments). These are the person's estimates; they feed the estimated NOI and the maintenance
  # reminders. Real money stays in transactions (FixedAssetTransaction). When the item has been turned
  # into a Recurring & Bills rule, that rule posts and forecasts it, and this item only points at it.
  class FixedAssetCashFlow < ActiveRecord::Base
    self.table_name = "finance_fixed_asset_cash_flows"

    INCOME_KINDS = %w[rental_income other_income].freeze
    OPERATING_KINDS = %w[operating_expense maintenance insurance property_tax other_expense].freeze
    KINDS = (INCOME_KINDS + OPERATING_KINDS + %w[debt_service capital_improvement]).freeze
    FREQUENCIES = %w[monthly quarterly annually one_time].freeze
    PER_YEAR = {"monthly" => 12, "quarterly" => 4, "annually" => 1, "one_time" => 0}.freeze
    # Recurring & Bills frequency and interval for each asset frequency (one-time items stay here).
    RULE_FREQUENCY = {"monthly" => ["monthly", 1], "quarterly" => ["monthly", 3], "annually" => ["yearly", 1]}.freeze

    belongs_to :user
    belongs_to :fixed_asset, class_name: "Finance::FixedAsset", inverse_of: :cash_flows
    belongs_to :recurring_rule, class_name: "Finance::RecurringRule", optional: true

    validates :kind, inclusion: {in: KINDS}
    validates :frequency, inclusion: {in: FREQUENCIES}
    validates :amount, presence: true, numericality: {greater_than: 0, less_than: 10**13}
    validates :note, length: {maximum: 200}
    validate do
      errors.add(:fixed_asset, :invalid) if fixed_asset && fixed_asset.user_id != user_id
      errors.add(:recurring_rule, :invalid) if recurring_rule && recurring_rule.user_id != user_id
      errors.add(:ends_on, :before_start) if starts_on && ends_on && ends_on < starts_on
    end

    def income? = INCOME_KINDS.include?(kind)
    def operating? = OPERATING_KINDS.include?(kind)

    # Whether the item applies on a day (inside its start and end dates).
    def active_on?(day) = (starts_on.nil? || starts_on <= day) && (ends_on.nil? || ends_on >= day)

    # Amount per year for a repeating item; a one-time item has none.
    def annual_amount = amount * PER_YEAR.fetch(frequency)
  end
end
