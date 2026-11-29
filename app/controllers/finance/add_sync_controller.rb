module Finance
  # Transactions › Add & Sync: one place for every way to bring transactions in. It links to the
  # existing tools (statement import, receipts, manual entry); it adds no new ingestion path. Connect
  # Financial Accounts is shown as Coming soon: there is no bank connection in BillieWeather.
  class AddSyncController < BaseController
    def show
      @inbox_drafts = current_user.finance_statement_drafts.active.order(:expires_at, :id).limit(10).select(:id, :filename)
      @inbox_receipts = Receipt.awaiting_review_for(current_user).newest_first.limit(10).select(:id, :merchant_name, :filename)
      @statement_count = current_user.finance_statements.count
      @open_receipts = current_user.finance_receipts.where(status: Receipt::OPEN_STATUSES).count
    end
  end
end
