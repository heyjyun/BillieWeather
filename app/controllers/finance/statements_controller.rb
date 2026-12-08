module Finance
  class StatementsController < BaseController
    PER_PAGE_OPTIONS = [25, 50, 100].freeze
    DEFAULT_PER_PAGE = PER_PAGE_OPTIONS.first
    helper_method :statements_page_path
    # Upload and parse endpoints run OCR text parsing and PDF extraction: limit per account and per address.
    # Runs after the authentication filter of Finance::BaseController, so current_user is set.
    rate_limit to: 30, within: 1.minute, by: -> { current_user.id }, name: "user", only: [:create, :preview],
      with: -> {
        response.headers["Retry-After"] = "60"
        head :too_many_requests
      }
    rate_limit to: 60, within: 1.minute, by: -> { request.remote_ip }, name: "ip", only: [:create, :preview],
      with: -> {
        response.headers["Retry-After"] = "60"
        head :too_many_requests
      }

    def index
      load_statement_lists
    end

    def preview
      render json: reviewed_import.call
    rescue StatementImporter::ImportError => error
      render json: {error: error.message}, status: :unprocessable_entity
    end

    def create
      if params.key?(:browser_document)
        return head :service_unavailable unless LocalOcr.enabled?
        doc = params.require(:browser_document)
        raise StatementImporter::ImportError, t("billie.browser_ocr.failure") unless doc.is_a?(ActionController::Parameters)
        draft = PdfStatementExtractor.new(user: current_user, file: nil, currency: @profile.currency)
          .from_browser_text(text: doc[:text], filename: doc[:filename], checksum: doc[:checksum])
        return redirect_to finance_statement_draft_path(draft), notice: t("billie.backend.pdf_needs_review")
      end
      return import_batch if params.key?(:files)

      file = params[:file]
      raise StatementImporter::ImportError, I18n.t("billie.backend.choose_files") if file.blank?
      unless file.is_a?(ActionDispatch::Http::UploadedFile)
        raise StatementImporter::ImportError, I18n.t("billie.backend.unreadable_files")
      end
      if file.size > StatementImporter::MAX_BYTES
        raise StatementImporter::ImportError, I18n.t("billie.backend.file_size_limit")
      end
      header = file.read(5)
      file.rewind
      if header == "%PDF-" || File.extname(file.original_filename.to_s).downcase == ".pdf"
        current_user.finance_statement_drafts.where("expires_at < ?", Time.current).delete_all
        draft = PdfStatementExtractor.new(user: current_user, file: file, currency: @profile.currency).call
        return import_pdf_automatically(draft) if draft.auto_importable?
        return redirect_to finance_statement_draft_path(draft), notice: I18n.t("billie.backend.pdf_needs_review")
      end
      importer = StatementImporter.new(user: current_user, file: file, currency: @profile.currency, date_column: params[:date_column])
      statement = importer.call
      @profile.touch
      notice = I18n.t("billie.backend.csv_imported", count: statement.transaction_count, filename: statement.filename, column: importer.date_column_used)
      if importer.duplicates_skipped.positive? || importer.duplicates_flagged.positive?
        notice += " " + I18n.t("billie.backend.import_duplicates_notice", skipped: importer.duplicates_skipped, flagged: importer.duplicates_flagged)
      end
      notice += " " + I18n.t("billie.backend.import_follow_up_failed") if importer.follow_up_failed?
      redirect_to finance_transactions_path, notice: imported_notice(notice)
    rescue StatementImporter::ImportError => error
      load_statement_lists
      @date_columns = error.date_columns if error.is_a?(StatementImporter::DateColumnRequired)
      flash.now[:alert] = error.message
      render :index, status: :unprocessable_entity
    end

    def destroy
      statement = current_user.finance_statements.find(params[:id])
      statement.destroy!
      BalanceSync.call(user: current_user)
      @profile.touch
      # Settings › Your database deletes statements too, and returns there.
      back = (params[:return_to] == "settings") ? settings_anchor_path("settings-database") : finance_statements_path
      redirect_to back, status: :see_other, notice: I18n.t("billie.backend.statement_deleted")
    end

    def update
      statement = current_user.finance_statements.find(params[:id])
      current_user.with_lock do
        account = if params[:bank_account_id].present?
          current_user.finance_bank_accounts.find(params[:bank_account_id])
        else
          details = params.require(:bank_account).permit(:bank_name, :name, :last4, :kind, :separate_account)
          unless details[:last4].to_s.match?(/\A\d{4}\z/) && details[:kind].in?(%w[cash credit]) &&
              details[:bank_name].to_s.strip.length.between?(1, 100) && details[:name].to_s.strip.length.between?(1, 100)
            raise StatementImporter::ImportError, I18n.t("billie.backend.account_details_required")
          end
          identity = StatementAccountIdentity.from_details(bank_name: details[:bank_name], account_name: details[:name],
            account_last4: details[:last4], account_kind: details[:kind])
          identity[:account_name] = details[:name].strip
          identity[:account_key] = Digest::SHA256.hexdigest(SecureRandom.uuid) if details[:separate_account] == "1"
          BankAccount.resolve(user: current_user, identity: identity) ||
            raise(StatementImporter::ImportError, I18n.t("billie.backend.account_details_unidentified"))
        end
        statement.update!(bank_account: account)
        BalanceSync.call(user: current_user)
      end
      # Land on the page that holds the row, wherever the current order puts it.
      redirect_to finance_statements_path(**{statement: statement.id, per_page: PER_PAGE_OPTIONS.find { |size| size != DEFAULT_PER_PAGE && size.to_s == params[:per_page].to_s }}.compact, anchor: "statement-#{statement.id}"), status: :see_other,
        notice: I18n.t("billie.backend.account_assigned")
    rescue StatementImporter::ImportError, ActiveRecord::RecordInvalid => error
      load_statement_lists
      flash.now[:alert] = error.is_a?(ActiveRecord::RecordInvalid) ? error.record.errors.full_messages.to_sentence : error.message
      render :index, status: :unprocessable_entity
    end

    def sample
      require "csv"
      today = finance_today
      csv = CSV.generate do |rows|
        rows << ["Date", "Description", "Amount", "Currency"]
        rows << [(today - 29).iso8601, "Salary deposit", "4200.00", @profile.currency]
        rows << [(today - 27).iso8601, "Rent payment", "-1400.00", @profile.currency]
        rows << [(today - 21).iso8601, "Grocery market", "-86.35", @profile.currency]
        rows << [(today - 15).iso8601, "Internet bill", "-65.00", @profile.currency]
        rows << [(today - 7).iso8601, "Office supplies", "-42.50", @profile.currency]
        rows << [today.iso8601, "Coffee shop", "-6.25", @profile.currency]
      end
      send_data csv, type: "text/csv; charset=utf-8", disposition: "attachment", filename: "billieweather-sample.csv"
    end

    private

    def load_statement_lists
      # index: the before_action has just synchronized; error re-renders after a write sync again.
      load_account_balances unless action_name == "index"
      paginate_statements
      @pending_drafts = current_user.finance_statement_drafts.active.order(created_at: :desc)
    end

    # Newest first (id breaks ties so pages never overlap). Count, page and position are SQL over the
    # user's own statements; only one page of rows is loaded. `statement=<id>` (or the older `assign=<id>`)
    # opens the page that holds that statement; another user's id finds nothing and falls back to `page`.
    def paginate_statements
      scope = current_user.finance_statements
      @statements_total = scope.count
      @per_page = PER_PAGE_OPTIONS.find { |size| size.to_s == params[:per_page].to_s } || DEFAULT_PER_PAGE
      @total_pages = [(@statements_total.to_f / @per_page).ceil, 1].max
      target = params[:statement].presence || params[:assign].presence
      target = scope.where(id: target).pick(:id, :created_at) if target.to_s.match?(/\A\d{1,18}\z/)
      @page = if target.is_a?(Array)
        id, created_at = target
        ahead = scope.where("finance_statements.created_at > :at OR (finance_statements.created_at = :at AND finance_statements.id > :id)", at: created_at, id: id).count
        ahead / @per_page + 1
      else
        params[:page].to_i.clamp(1, @total_pages)
      end
      @statements = scope.includes(:bank_account).order(created_at: :desc, id: :desc).offset((@page - 1) * @per_page).limit(@per_page)
    end

    # A link to another page of the list. Page links carry only what shapes the list; the row targets
    # (statement, assign) are dropped so the page number wins.
    def statements_page_path(page)
      query = {page: page}
      query[:per_page] = @per_page if @per_page != DEFAULT_PER_PAGE
      query[:account_review] = "1" if params[:account_review] == "1"
      finance_statements_path(**query, anchor: "statement-history")
    end

    def reviewed_import
      ReviewedStatementImport.new(user: current_user, files: params[:files], currency: @profile.currency, date_column: params[:date_column])
    end

    def import_batch
      @import_results = if params[:account_review] == "1"
        raise StatementImporter::ImportError, I18n.t("billie.backend.pdf_review_confirm") if params[:review_token].blank?
        reviewed_import.call(token: params[:review_token])
      else
        BatchStatementImport.new(user: current_user, files: params[:files], currency: @profile.currency, date_column: params[:date_column]).call
      end
      @profile.touch if @import_results.any? { |result| result[:status] == "imported" }
      load_statement_lists
      accepted = @import_results.any? { |result| result[:status] != "failed" }
      render :index, status: accepted ? :ok : :unprocessable_entity
    end

    # Nothing in the PDF needed a person's attention, so import it straight away.
    # Keep the draft for review if the import itself is refused (for example, a duplicate).
    def import_pdf_automatically(draft)
      statement = DraftImport.new(user: current_user, draft: draft).call
      @profile.touch
      redirect_to finance_transactions_path, notice: imported_notice(I18n.t("billie.backend.pdf_imported_automatically", count: statement.transaction_count, filename: statement.filename))
    rescue StatementImporter::ImportError => error
      redirect_to finance_statement_draft_path(draft), alert: error.message
    end
  end
end
