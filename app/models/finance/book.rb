module Finance
  # A financial book (账本): the future tenant boundary. Each user gets one default book lazily;
  # existing tables are still scoped by user_id (spec §1).
  class Book < ActiveRecord::Base
    self.table_name = "finance_books"

    belongs_to :user
    validates :name, presence: true, length: {maximum: 60}
    validates :base_currency, inclusion: {in: Fx::Registry::SELECTABLE}
    validates :book_type, inclusion: {in: %w[personal business]}
    validates :month_start_day, numericality: {only_integer: true, in: 1..28}

    # A book that becomes the owner's Business book has every existing source posted. The request is a durable
    # outbox marker written with the change; the same holds when its functional currency changes, because every
    # entry is stated in it.
    before_save :lock_journal_mode, if: -> { default_book? && book_type == "business" && archived_at.nil? &&
      (will_save_change_to_book_type? || will_save_change_to_base_currency? || will_save_change_to_archived_at? || will_save_change_to_default_book?) }
    after_save :reconcile_existing_sources, if: -> { default_book? && book_type == "business" && archived_at.nil? &&
      (saved_change_to_book_type? || saved_change_to_base_currency? || saved_change_to_archived_at? || saved_change_to_default_book?) }

    def lock_journal_mode
      Accounting::Outbox.lock_book_modes([user_id], exclusive: true)
    end

    def reconcile_existing_sources
      Accounting::Outbox.mark_book(user_id)
    end
    private :lock_journal_mode, :reconcile_existing_sources

    def self.default_for(user)
      find_by(user_id: user.id, default_book: true) || create!(user: user, default_book: true,
        name: user.try(:cloud_database_name).presence || "Personal",
        base_currency: Profile.find_by(user_id: user.id)&.currency || "USD")
    rescue ActiveRecord::RecordNotUnique
      find_by!(user_id: user.id, default_book: true)
    end
  end
end
