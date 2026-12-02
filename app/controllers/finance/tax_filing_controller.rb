module Finance
  # Tax Filing: readiness, an unofficial return preview (workpaper), filing methods and filing history.
  #
  # BillieWeather never files and never simulates filing. Native electronic filing is gated off: it requires
  # jurisdiction-specific authorization (for the US: an IRS e-file application/EFIN, ETIN, yearly Assurance
  # Testing System approval and MeF specifications; docs/research/tax-competitive-matrix.md). Filing records
  # are what the person reports about a filing they made elsewhere, and are labelled "reported by you".
  class TaxFilingController < BaseController
    include TaxWorkspaceContext

    METHODS = %w[tax_software tax_professional authority_service paper native_efile].freeze
    AVAILABLE_METHODS = (METHODS - ["native_efile"]).freeze
    STATUSES = %w[preparing ready_for_review filed_reported accepted_reported rejected_reported amended_reported].freeze

    def show
      @readiness = Tax::Readiness.checklist(tax_profile, tax_summary, tax_assessment)
      @filings = tax_workspace.filings.select { |row| row["subject_id"] == tax_subject["id"] }.sort_by { |row| [row["tax_year"].to_i, row["recorded_at"].to_s] }.reverse
    end

    def create_record
      rescue_tax_errors do
        method = params[:method].to_s
        status = params[:status].to_s
        raise ArgumentError unless AVAILABLE_METHODS.include?(method) && STATUSES.include?(status)
        filed_on = params[:filed_on].present? ? (Date.iso8601(params[:filed_on].to_s) rescue raise(ArgumentError)) : nil
        tax_update("filing_recorded") do |workspace, profile|
          row = {"id" => Tax::Workspace.new_id, "subject_id" => tax_subject["id"], "tax_year" => tax_year, "jurisdiction" => profile.jurisdiction,
                 "method" => method, "status" => status, "filed_on" => filed_on&.iso8601, "reference" => masked(params[:reference]),
                 "note" => params[:note].to_s.first(300).presence, "reported_by" => "user", "recorded_at" => Time.current.utc.iso8601}.compact
          workspace.filings << row
          workspace.audit!("filing_recorded", {"filing" => row["id"], "status" => status, "method" => method})
        end
        tax_redirect(finance_tax_filing_path(tab: "history"), notice: t("billie.tax.filing.saved"))
      end
    end

    def update_record
      rescue_tax_errors do
        status = params[:status].to_s
        raise ArgumentError unless STATUSES.include?(status)
        tax_update("filing_updated") do |workspace, _|
          row = workspace.find("filings", params[:id]) or raise ActiveRecord::RecordNotFound
          (row["history"] ||= []) << {"status" => row["status"], "at" => Time.current.utc.iso8601}
          row["status"] = status
          workspace.audit!("filing_updated", {"filing" => row["id"], "status" => status})
        end
        tax_redirect(finance_tax_filing_path(tab: "history"), notice: t("billie.tax.filing.saved"))
      end
    end

    private

    # Confirmation numbers are kept as the last four characters only.
    def masked(value)
      text = value.to_s.gsub(/\s/, "").first(40)
      return nil if text.empty?
      "•••#{text.last(4)}"
    end
  end
end
