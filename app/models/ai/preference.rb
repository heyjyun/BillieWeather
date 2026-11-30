module Ai
  # How one person wants AI requests routed. A missing row means the defaults: BillieWeather AI,
  # manual selection, no fallback. Fallbacks are an explicit, ordered list the person chose; a
  # provider that is not on it is never used, so nobody is silently moved to a paid service or to a
  # provider they did not approve.
  class Preference < ActiveRecord::Base
    self.table_name = "ai_preferences"

    MANAGED = "managed"
    DISABLED = "disabled"
    # Settings › Language › AI responses. NULL follows the interface language.
    RESPONSE_LOCALES = %w[en zh-CN zh-TW ja ko es].freeze

    # A write of the AI Connections switch based on an older revision than the stored one.
    class StaleSwitch < StandardError
      attr_reader :preference

      def initialize(preference)
        @preference = preference
        super("stale")
      end
    end

    belongs_to :user
    validates :default_model, length: {maximum: 120}, format: {with: /\A[\w.:\/@+-]*\z/}, allow_blank: true
    validates :monthly_token_limit, :monthly_spend_limit_micros, numericality: {greater_than_or_equal_to: 0, only_integer: true}, allow_nil: true
    validates :review_cadence, inclusion: {in: Finance::ScheduledReview::CADENCES}, allow_nil: true
    validates :response_locale, inclusion: {in: RESPONSE_LOCALES}, allow_nil: true
    validate :targets_belong_to_user

    # Always read fresh: preferences may change between requests within one process (no stale has_one cache).
    def self.for(user) = find_by(user_id: user.id) || new(user: user)

    # Settings › Features & Sidebar › AI Connections. An explicit choice wins. Without one (accounts
    # from before the switch existed) it is on only for an account that has a connection it did not
    # revoke, so nobody's working connection is interrupted and new accounts start with it off.
    def custom_connections_enabled?
      return custom_connections_enabled unless custom_connections_enabled.nil?
      return @derived_custom_connections if defined?(@derived_custom_connections)
      @derived_custom_connections = user_id.present? && Connection.usable.where(user_id: user_id).exists?
    end

    def custom_connections_explicit? = !custom_connections_enabled.nil?

    # Turns AI Connections on or off for the account. Connections, their keys and the routing choices
    # are kept either way, so switching back on restores them. `expected_revision` (from the device
    # that shows the switch) refuses a write based on an older state with StaleSwitch.
    def self.set_custom_connections!(user:, enabled:, expected_revision: nil, now: Time.current)
      transaction do
        user.lock!
        preference = find_by(user_id: user.id) || new(user: user)
        raise StaleSwitch, preference if !expected_revision.nil? && expected_revision != preference.custom_connections_revision
        preference.custom_connections_enabled = enabled
        preference.custom_connections_revision += 1
        preference.custom_connections_changed_at = now
        preference.save!
        preference
      end
    end

    # The language AI answers in: the person's choice, else the interface language.
    def response_language(fallback = I18n.locale) = response_locale.presence || fallback.to_s

    # A task override, an account, managed AI, or an explicitly disabled default.
    def target_for(task)
      overrides = task_overrides.is_a?(Hash) ? task_overrides : {}
      override = overrides[task.to_s]
      override ||= overrides[Tasks::CHAT] if task.to_s == Tasks::AGENT
      normalize(override) || normalize(default_connection_id) || normalize(overrides["default"]) || MANAGED
    end

    def fallback_targets = Array(fallbacks).filter_map { |entry| normalize(entry) }.uniq - [DISABLED]

    private

    def normalize(value)
      return value.to_s if [MANAGED, DISABLED].include?(value.to_s)
      Integer(value.to_s, exception: false)
    end

    def targets_belong_to_user
      ids = ([default_connection_id] + Array(task_overrides&.values) + Array(fallbacks)).filter_map { |value| normalize(value) }.grep(Integer)
      errors.add(:task_overrides, :invalid) unless (task_overrides || {}).keys.all? { |task| task == "default" || Tasks::ALL.include?(task) }
      return if ids.empty?
      owned = Connection.where(user_id: user_id, id: ids).pluck(:id)
      errors.add(:base, :invalid) unless (ids - owned).empty?
    end
  end
end
