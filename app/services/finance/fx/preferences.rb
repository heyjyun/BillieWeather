module Finance
  module Fx
    class Preferences
      FIELDS = %i[base_currency fx_auto_refresh fx_show_original fx_show_change].freeze

      def initialize(user)
        @user = user
      end

      def read
        book = Book.find_by(user: @user, default_book: true)
        book ? book.slice(*FIELDS) : {base_currency: @user.finance_profile&.currency || "USD",
                                      fx_auto_refresh: true, fx_show_original: true, fx_show_change: false}.with_indifferent_access
      end

      def update!(fields)
        @user.with_lock { Book.default_for(@user).update!(fields.slice(*FIELDS)) }
        read
      end

      def status
        store = Store.new
        state = store.health("latest") || {}
        row = store.record_on(on: Time.now.utc.to_date)
        quote = row ? store.archive_records([row]).first : {snapshot: nil, synchronized_at: nil}
        quote.merge(preferences: read, last_success: state["succeeded_at"], errors: state.fetch("errors", []), retry_after: state["retry_after"])
      end
    end
  end
end
