require "test_helper"

class Tax::FilingTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @store = Tax::WorkspaceStore.new(@user)
    @subject_id = @store.load.active_subject["id"]
    @year = 2026
  end

  test "records a filing and updates it in place, never duplicating the row" do
    workspace = @store.load
    row = Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: @year, status: "in_progress", method: "self_prepared")
    assert_equal "in_progress", row["status"]
    assert_equal "self_prepared", row["method"]
    assert_equal 1, workspace.filings.length

    row2 = Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: @year, status: "filed", filed_on: "2027-03-01",
      confirmation_number: "xyz", final_liability: "1,234.50", actual_payments: "900", refund_amount: nil, note: "via CPA")
    assert_equal row["id"], row2["id"], "updates the same record instead of creating a second one"
    assert_equal 1, workspace.filings.length
    assert_equal "filed", row2["status"]
    assert_equal "self_prepared", row2["method"], "an omitted method keeps the previous one"
    assert_equal "2027-03-01", row2["filed_on"]
    assert_equal "1234.50", row2["final_liability"]
    assert_equal "900.00", row2["actual_payments"]
    assert_nil row2["refund_amount"]
    assert_equal "via CPA", row2["note"]
    assert_equal row2, Tax::Filing.current(workspace, @subject_id, @year)
  end

  test "refuses an unknown method or status instead of silently storing it" do
    workspace = @store.load
    assert_raises(ArgumentError) { Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: @year, status: "filed", method: "bogus") }
    assert_raises(ArgumentError) { Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: @year, status: "bogus") }
    assert_empty workspace.filings
  end

  test "each tax year and subject keeps its own filing record" do
    workspace = @store.load
    other_subject = workspace.add_subject(kind: "business", name: "Side LLC")["id"]
    Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: 2025, status: "filed")
    Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: 2026, status: "not_started")
    Tax::Filing.record!(workspace, subject_id: other_subject, tax_year: 2026, status: "in_progress")
    assert_equal 3, workspace.filings.length
    assert_equal "filed", Tax::Filing.current(workspace, @subject_id, 2025)["status"]
    assert_equal "not_started", Tax::Filing.current(workspace, @subject_id, 2026)["status"]
    assert_equal "in_progress", Tax::Filing.current(workspace, other_subject, 2026)["status"]
  end

  test "the journey step reflects real readiness, not an arbitrary count, and 'file' only once filed" do
    profile = Tax::Profile.new(@store.load, subject_id: @subject_id, tax_year: @year)
    summary = Tax::Ledger::Summary.new(currency: "USD", totals: {}, counts: {}, rows: [], payments: [], excluded_currency: 0, truncated: false)
    assessment = Tax::Assessment.new(profile, summary: summary, today: Date.new(@year, 6, 1)).call
    readiness = Tax::Readiness.checklist(profile, summary, assessment)
    assert_equal "profile", Tax::Filing.step(readiness, nil), "an empty profile is never 'ready to export'"

    workspace = @store.load
    filed = Tax::Filing.record!(workspace, subject_id: @subject_id, tax_year: @year, status: "filed")
    assert_equal "file", Tax::Filing.step(readiness, filed)
  end
end
