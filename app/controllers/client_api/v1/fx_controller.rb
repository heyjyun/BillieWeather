module ClientApi
  module V1
    class FxController < BaseController
      before_action :authenticate_client!
      rate_limit to: 60, within: 1.minute, by: -> { current_user.id }, with: -> { head :too_many_requests }

      # Days of history in one `before` page. One sheet per day, so a page is a bounded batch of public rate sheets.
      HISTORY_PAGE = 64

      def show
        store = Finance::Fx::Store.new
        if (after = selection_cursor)
          rows = store.selection_page(after: after, limit: HISTORY_PAGE)
          return render json: {selections: rows, selection_after: rows.last&.fetch(:selection_revision) || after}
        end
        status = Finance::Fx::Preferences.new(current_user).status
        status[:selection_through] = store.selection_through
        before = history_cursor
        if params[:archive] == "1" && before
          # Older history, newest first (PWA-035): the sheet a valuation of each day uses (the order of
          # Fx::Store#latest_scope), for days before the cursor. An app walks back with `history_before` until it
          # is null, so it can value entries older than its first refresh. The cursor is a calendar day and the
          # answer public rate sheets: no ledger data in either direction.
          days = Finance::Fx::Store::Sheet.where(effective_on: ...before).distinct.order(effective_on: :desc).limit(HISTORY_PAGE + 1).pluck(:effective_on)
          page = days.first(HISTORY_PAGE)
          rows = store.ordered(Finance::Fx::Store::Sheet.where(effective_on: page)).select("DISTINCT ON (effective_on) finance_fx_snapshots.*")
          status[:history] = store.archive_records(rows.to_a)
          status[:history_before] = (days.length > HISTORY_PAGE) ? page.last.iso8601 : nil
        elsif params[:archive] == "1"
          # Only public rate sheets travel in this batch. The cursor contains no ledger data.
          recent = store.archive_records(store.recent(limit: 32).to_a)
          version = Digest::SHA256.hexdigest(recent.map { |item| [item[:snapshot].fetch("id"), item[:selection_revision]] }.to_json)
          status[:archive_version] = version
          status[:archive] = recent if version != params[:known]
        end
        render json: status
      end

      private

      def selection_cursor
        value = params[:selection_after].to_s
        value.to_i if value.match?(/\A[0-9]{1,16}\z/) && value.to_i <= (2**53 - 1)
      end

      # The `before` day of a history page; nil when absent or not an ISO date (the request is then the regular one).
      def history_cursor
        Date.iso8601(params[:before].to_s) if params[:before].present?
      rescue Date::Error
        nil
      end
    end
  end
end
