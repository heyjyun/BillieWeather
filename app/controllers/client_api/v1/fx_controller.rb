module ClientApi
  module V1
    class FxController < BaseController
      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }

      # Days of history in one `before` page. One sheet per day, so a page is a bounded batch of public rate sheets.
      HISTORY_PAGE = 64

      def show
        status = Finance::Fx::Preferences.new(current_user).status
        before = history_cursor
        if params[:archive] == "1" && before
          # Older history, newest first (PWA-035): the sheet a valuation of each day uses (the order of
          # Fx::Store#latest_scope), for days before the cursor. An app walks back with `history_before` until it
          # is null, so it can value entries older than its first refresh. The cursor is a calendar day and the
          # answer public rate sheets: no ledger data in either direction.
          days = Finance::Fx::Store::Sheet.where(effective_on: ...before).distinct.order(effective_on: :desc).limit(HISTORY_PAGE + 1).pluck(:effective_on)
          page = days.first(HISTORY_PAGE)
          rows = Finance::Fx::Store::Sheet.where(effective_on: page).select("DISTINCT ON (effective_on) payload, synchronized_at, effective_on")
            .order(effective_on: :desc).order(Arel.sql("(payload->>'provider' = 'Frankfurter') DESC")).order(synchronized_at: :desc, id: :desc)
          status[:history] = rows.map { |row| {snapshot: row.payload, synchronized_at: row.synchronized_at.iso8601(6)} }
          status[:history_before] = (days.length > HISTORY_PAGE) ? page.last.iso8601 : nil
        elsif params[:archive] == "1"
          # Only public rate sheets travel in this batch. The cursor contains no ledger data.
          recent = Finance::Fx::Store::Sheet.order(effective_on: :desc, synchronized_at: :desc, id: :desc).limit(32)
          ids = recent.pluck(:id)
          version = Digest::SHA256.hexdigest(ids.join)
          status[:archive_version] = version
          if version != params[:known]
            status[:archive] = Finance::Fx::Store::Sheet.where(id: ids).pluck(:payload, :synchronized_at)
              .map { |snapshot, stamp| {snapshot: snapshot, synchronized_at: stamp.iso8601(6)} }
          end
        end
        render json: status
      end

      private

      # The `before` day of a history page; nil when absent or not an ISO date (the request is then the regular one).
      def history_cursor
        Date.iso8601(params[:before].to_s) if params[:before].present?
      rescue Date::Error
        nil
      end
    end
  end
end
