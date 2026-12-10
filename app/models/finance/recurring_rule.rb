module Finance
  # A template plus a schedule that creates entries (周期记账). Posting is idempotent per date.
  class RecurringRule < ActiveRecord::Base
    self.table_name = "finance_recurring_rules"

    AMOUNT_KINDS = %w[fixed variable estimated unknown].freeze
    RECORDING_METHODS = %w[smart_match auto_record confirm_before_recording forecast_only].freeze
    PERSONAL_OR_BUSINESS = %w[personal business].freeze
    # Never post a transaction for these on the person's own initiative (post_due or page-open auto-post):
    # forecast_only is informational only, confirm_before_recording needs an explicit #confirm per occurrence.
    NEVER_AUTO_POST = %w[confirm_before_recording forecast_only].freeze

    belongs_to :user
    has_many :transactions, class_name: "Finance::Transaction", dependent: :nullify
    # A fixed-asset expected cost turned into this rule points at it through a composite (rule, owner) foreign key
    # with no ON DELETE action. Deleting the rule unlinks the cost (only recurring_rule_id; user_id stays), so it
    # returns to the asset's own forecast list instead of the delete failing on the foreign key.
    has_many :fixed_asset_cash_flows, class_name: "Finance::FixedAssetCashFlow", dependent: :nullify

    validates :name, presence: true, length: {maximum: 60}
    validates :frequency, inclusion: {in: Domain::FREQUENCIES}
    validates :interval, numericality: {only_integer: true, in: 1..365}
    validates :start_on, presence: true
    validate :end_after_start

    before_save { self.next_on ||= start_on }

    def kind = template["kind"]

    def amount_kind = template["amount_kind"].presence || "fixed"

    def recording_method = template["recording_method"].presence || "smart_match"

    def never_auto_post? = NEVER_AUTO_POST.include?(recording_method)

    # An installment schedule's total occurrence count (e.g. a 12-payment loan), or nil for an
    # open-ended schedule. Stored in `template` (no column) alongside amount_kind/recording_method.
    def occurrence_limit = template["occurrences_limit"].presence&.to_i

    # Entries already posted for this rule (every one carries recurring_on, set only by
    # Finance::RecurringPoster / the recurring.confirm command).
    def occurrences_posted = transactions.distinct.count(:recurring_on)

    # Schedule status (distinct from an individual occurrence's status): active, paused or ended.
    def schedule_status(today = user.finance_today)
      return "paused" if paused
      return "ended" if end_on && end_on < today
      return "ended" if occurrence_limit && occurrences_posted >= occurrence_limit
      "active"
    end

    # Dates on or before `today` that still need an entry.
    def due_dates(today = user.finance_today)
      return [] if paused
      last = [today, end_on].compact.min
      # Anchored on start_on so month-end days do not drift (Jan 31 -> Feb 28 -> Mar 31).
      # Enumeration starts at the first occurrence on or after next_on (not at start_on), so the 120-date window
      # bounds the work, not the rule's whole history: an old daily rule still has due dates.
      from = next_on || start_on
      current = (from <= start_on) ? start_on : Domain.next_occurrence(start_on, from - 1, frequency, interval)
      dates = []
      while current <= last && dates.length < 120
        dates << current
        current = Domain.next_occurrence(start_on, current, frequency, interval)
      end
      cap(dates)
    end

    def upcoming(count = 3, from: user.finance_today, through: nil)
      first = [next_on || start_on, from].max
      dates = []
      current = (first == start_on) ? start_on : Domain.next_occurrence(start_on, first - 1, frequency, interval)
      last = [end_on, through].compact.min
      while dates.length < count && (last.nil? || current <= last)
        dates << current
        current = Domain.next_occurrence(start_on, current, frequency, interval)
      end
      cap(dates)
    end

    private

    # An installment schedule never offers (or posts, via due_dates) more occurrences than its limit,
    # counting ones already posted: a 12-payment plan with 10 posted offers at most 2 more.
    def cap(dates)
      return dates unless (limit = occurrence_limit)
      remaining = limit - occurrences_posted
      remaining.positive? ? dates.first(remaining) : []
    end

    def end_after_start
      errors.add(:end_on, :invalid) if end_on && start_on && end_on < start_on
    end
  end
end
