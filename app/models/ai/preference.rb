module Ai
  # How one person wants AI requests routed. A missing row means the defaults: BillieWeather AI,
  # manual selection, no fallback. Fallbacks are an explicit, ordered list the person chose; a
  # provider that is not on it is never used, so nobody is silently moved to a paid service or to a
  # provider they did not approve.
  class Preference < ActiveRecord::Base
    self.table_name = "ai_preferences"

    MANAGED = "managed"

    belongs_to :user
    validates :default_model, length: {maximum: 120}, format: {with: /\A[\w.:\/@+-]*\z/}, allow_blank: true
    validates :monthly_token_limit, :monthly_spend_limit_micros, numericality: {greater_than_or_equal_to: 0, only_integer: true}, allow_nil: true
    validate :targets_belong_to_user

    # Always read fresh: preferences may change between requests within one process (no stale has_one cache).
    def self.for(user) = find_by(user_id: user.id) || new(user: user)

    # "managed" or a connection id (Integer) for a task; the default when the task has no override.
    def target_for(task)
      override = task_overrides.is_a?(Hash) ? task_overrides[task.to_s] : nil
      normalize(override) || normalize(default_connection_id) || MANAGED
    end

    def fallback_targets = Array(fallbacks).filter_map { |entry| normalize(entry) }.uniq

    private

    def normalize(value)
      return MANAGED if value.to_s == MANAGED
      Integer(value.to_s, exception: false)
    end

    def targets_belong_to_user
      ids = ([default_connection_id] + Array(task_overrides&.values) + Array(fallbacks)).filter_map { |value| normalize(value) }.grep(Integer)
      return if ids.empty?
      owned = Connection.where(user_id: user_id, id: ids).pluck(:id)
      errors.add(:base, :invalid) unless (ids - owned).empty?
      errors.add(:task_overrides, :invalid) unless (task_overrides || {}).keys.all? { |task| Tasks::ALL.include?(task) }
    end
  end
end
