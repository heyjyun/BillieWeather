module Tax
  # Tax Filing: the readiness-to-export-to-outcome journey (docs/architecture/tax-department.md). Export and
  # the readiness checklist already exist (Tax::Workpaper, Tax::Readiness); this adds the one new entity the
  # journey needs: the person's own record of how they filed and what actually happened. BillieWeather never
  # files, pays or transmits anything on the person's behalf -- "method" and "status" are user-reported.
  module Filing
    METHODS = %w[self_prepared tax_software cpa_or_advisor irs_free_file other undecided].freeze
    STATUSES = %w[not_started in_progress filed accepted rejected amended].freeze

    module_function

    def current(workspace, subject_id, tax_year)
      workspace.filings.find { |row| row["subject_id"] == subject_id && row["tax_year"].to_i == tax_year.to_i }
    end

    # Journey step, derived from readiness + whether a filing record exists yet (never an arbitrary number).
    def step(readiness, filing)
      return "file" if filing && %w[filed accepted amended].include?(filing["status"])
      return "profile" unless readiness["items"].find { |item| item["code"] == "jurisdiction" }&.dig("status") == "ok"
      return "income" if readiness["items"].any? { |item| item["code"] == "transactions_reviewed" && item["status"] != "ok" }
      return "deductions" if readiness["items"].any? { |item| item["code"] == "changed_transactions" && item["status"] != "ok" }
      return "documents" if readiness["items"].any? { |item| item["code"] == "documents" && item["status"] == "missing" }
      return "review" if readiness["score"] < 100
      "export"
    end

    def record!(workspace, subject_id:, tax_year:, status:, now: Time.current, method: nil, filed_on: nil,
      confirmation_number: nil, final_liability: nil, actual_payments: nil, refund_amount: nil, note: nil)
      method = method.to_s
      status = status.to_s
      raise ArgumentError, "unknown filing method" unless method.empty? || METHODS.include?(method)
      raise ArgumentError, "unknown filing status" unless STATUSES.include?(status)
      parsed_filed_on = filed_on.presence && begin
        Date.iso8601(filed_on.to_s)
      rescue
        (raise ArgumentError, "invalid filed_on")
      end
      row = current(workspace, subject_id, tax_year) || {"id" => Workspace.new_id, "subject_id" => subject_id, "tax_year" => tax_year.to_i}
      row.merge!(
        "method" => method.presence || row["method"], "status" => status,
        "filed_on" => parsed_filed_on&.iso8601 || row["filed_on"],
        "confirmation_number" => confirmation_number.to_s.strip.first(80).presence || row["confirmation_number"],
        "final_liability" => Money.to_s(Money.parse(final_liability)) || row["final_liability"],
        "actual_payments" => Money.to_s(Money.parse(actual_payments)) || row["actual_payments"],
        "refund_amount" => Money.to_s(Money.parse(refund_amount)) || row["refund_amount"],
        "note" => note.to_s.strip.first(300).presence || row["note"], "updated_at" => now.utc.iso8601
      ).compact!
      workspace.filings.reject! { |existing| existing["id"] == row["id"] }
      workspace.filings << row
      workspace.audit!("filing_recorded", {"filing" => row["id"], "status" => status, "method" => row["method"]}, now: now)
      workspace.learn!("filing_recorded", {"status" => status, "method" => row["method"]}, now: now)
      row
    end
  end
end
