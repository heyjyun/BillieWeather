module Community
  # An honorary badge granted by an admin. Badges stack: one person can hold
  # Founding Member and Founding Patron at the same time. Contribution reward eligibility uses the active Founding Member grant.
  class Honor < ActiveRecord::Base
    self.table_name = "community_honors"

    KINDS = %w[founding_member founding_patron].freeze
    # How a Founding Patron's transfer was received; "other" covers anything outside the four QR codes.
    RECORDED_PAYMENT_METHODS = (Community::PAYMENT_METHODS + %w[other]).freeze

    belongs_to :user
    belongs_to :granted_by, class_name: "User", optional: true
    belongs_to :revoked_by, class_name: "User", optional: true

    scope :active, -> { where(revoked_at: nil) }
    scope :patrons, -> { where(kind: "founding_patron") }

    before_validation :normalize
    # Billie Credits keeps an audit of every Founding Member grant and revocation, and applies the
    # membership-change policy to open reward claims (BillieCredits::RewardClaims.membership_changed!).
    after_commit :record_membership_change, on: [:create, :update]

    validates :kind, inclusion: {in: KINDS}
    validates :granted_at, presence: true
    validates :payment_method, inclusion: {in: RECORDED_PAYMENT_METHODS}, allow_nil: true
    validates :note, length: {maximum: 1000}
    validates :revoke_reason, length: {maximum: 500}
    validate :patron_transfer_confirmed, if: :founding_patron?
    validate :one_active_badge_per_kind, if: -> { active? && (new_record? || will_save_change_to_revoked_at?) }

    def self.grant!(user:, kind:, by:, **attributes)
      create!(user: user, kind: kind, granted_by: by, **attributes)
    rescue ActiveRecord::RecordNotUnique
      # Two admins granting at the same moment: the partial unique index is the final word.
      honor = new(user: user, kind: kind)
      honor.errors.add(:base, I18n.t("billie.community.admin.duplicate_badge"))
      raise ActiveRecord::RecordInvalid, honor
    end

    def active?
      revoked_at.nil?
    end

    def founding_patron?
      kind == "founding_patron"
    end

    def revoke!(by:, reason: nil)
      with_lock do
        update!(revoked_at: Time.current, revoked_by: by, revoke_reason: reason) if active?
      end
    end

    private

    def record_membership_change
      return unless previously_new_record? || previous_changes.key?("revoked_at")
      BillieCredits::RewardClaims.membership_changed!(self)
    rescue => error
      # The badge change itself is already committed; never fail the admin action over its audit row.
      Rails.logger.error("Billie Credits membership audit failed: #{error.class}")
    end

    def normalize
      self.granted_at ||= Time.current
      self.payment_method = payment_method.presence
      self.note = note.to_s.strip.presence
      self.revoke_reason = revoke_reason.to_s.strip.presence
    end

    def one_active_badge_per_kind
      scope = self.class.active.where(user_id: user_id, kind: kind)
      scope = scope.where.not(id: id) if persisted?
      errors.add(:base, I18n.t("billie.community.admin.duplicate_badge")) if scope.exists?
    end

    def patron_transfer_confirmed
      errors.add(:base, I18n.t("billie.community.admin.patron_requires_confirmation")) if confirmed_at.blank? || payment_method.blank?
    end
  end
end
