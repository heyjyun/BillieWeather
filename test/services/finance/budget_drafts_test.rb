require "test_helper"

# Finance::BudgetDrafts: the whole-plan draft-to-action lifecycle (spec §9.4/§9.5/§10/§11/§24 "AI Operations").
# Plans here stand in for what the shared Billie Command pipeline extracts from a conversation (a stubbed
# interpreter): no model, no network.
class Finance::BudgetDraftsTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @other = create(:onboarded_user, usage_region: "US")
    @drafts = Finance::BudgetDrafts.new(@user)
  end

  def trip_plan(**overrides)
    {"name" => "Japan trip", "purpose" => "travel", "method" => "envelope", "period" => "year", "currency" => "USD", "scope" => "",
     "amount" => "4,000", "assumptions" => ["7 days, 2 travelers"],
     "lines" => [
       {"label" => "Flights", "amount" => "1500", "source" => {"kind" => "verified", "provider" => "fixture-fares", "retrieved_at" => "2026-12-01T10:00:00Z"}},
       {"label" => "Hotels", "amount" => "1400", "source" => {"kind" => "estimate"}},
       {"label" => "Food", "amount" => "600", "category" => "Food & dining"},
       {"label" => "Emergency fund", "amount" => "300", "kind" => "savings"}
     ]}.merge(overrides.transform_keys(&:to_s))
  end

  def count = Finance::Budget.count + Finance::BudgetAllocation.count + Finance::BudgetGoal.count

  def confirm(proposal, plan, key: "key-#{SecureRandom.hex(4)}", activate: true, service: @drafts)
    service.confirm(token: proposal.token, plan: plan, idempotency_key: key, confirmed: true, activate: activate)
  end

  test "propose returns a normalized plan, a method-aware preview and a token, and mutates nothing" do
    before = count
    result = @drafts.propose(trip_plan)
    assert result.ok, result.errors.inspect
    assert_equal before, count
    assert_equal "4000.00", result.plan["amount"]
    assert_equal "3800.00", result.preview[:totals][:planned]
    assert_equal "200.00", result.preview[:totals][:unallocated]
    assert_equal "300.00", result.preview[:totals][:savings], "savings are not spending"
    assert_equal "3500.00", result.preview[:totals][:spending]
    assert_equal({"verified" => 1, "historical" => 0, "user" => 2, "estimate" => 1, "unknown" => 0}, result.preview[:sources])
    assert(result.warnings.any? { |w| w[:code] == "estimated_values" })
    assert result.activatable
    assert result.token.present?
  end

  test "preview uses real spending in the period from the ledger" do
    account = Finance::BankAccount.create!(user: @user, identity_key: "d" * 64, bank_name: "Synthetic Bank", name: "Checking", currency: "USD", last4: "1234", kind: "cash")
    Finance::Transaction.create!(user: @user, bank_account: account, entry_origin: "manual", kind: "expense", amount: "-45.00",
      booked_on: @user.finance_today, description: "Synthetic", category: "Food & dining", category_source: "user")
    result = @drafts.propose(trip_plan)
    assert_equal "45.00", result.preview[:current_period][:spent], "the everything budget sees it too"
    food = result.preview[:allocations].find { |row| row[:label] == "Food" }
    assert_equal "45.00", food[:actual]
  end

  test "server-side validation rejects invalid plans with field errors" do
    result = @drafts.propose(trip_plan("method" => "nonsense", "amount" => "-5",
      "lines" => [{"label" => "A", "amount" => "1.234"}, {"label" => "a", "amount" => "1"}, {"label" => "B", "amount" => "1", "source" => {"kind" => "verified"}}]))
    refute result.ok
    codes = result.errors.map { |e| [e[:field], e[:code]] }
    assert_includes codes, ["method", "invalid"]
    assert_includes codes, ["amount", "invalid_amount"]
    assert_includes codes, ["lines[0].amount", "invalid_amount"]
    assert_includes codes, ["lines[1].label", "duplicate"]
    assert_includes codes, ["lines[2].source", "unverified"], "a verified price needs its provider and retrieval time"
    assert_nil result.token
  end

  test "method-specific validation and previews" do
    zero = @drafts.propose(trip_plan("method" => "zero_based", "amount" => "1000", "lines" => [{"label" => "Rent", "amount" => "1200"}]))
    assert_includes zero.errors.map { |e| e[:code] }, "over_allocated"

    partial = @drafts.propose(trip_plan("method" => "zero_based", "amount" => "1000", "lines" => [{"label" => "Rent", "amount" => "800"}, {"label" => "Save", "amount" => "100", "kind" => "savings"}]))
    assert partial.ok
    refute partial.activatable, "every dollar needs a job before a zero-based budget activates"
    assert_equal "100.00", partial.preview[:zero_based][:unallocated]
    assert_equal "100.00", partial.preview[:zero_based][:by_kind]["savings"]

    pct = @drafts.propose(trip_plan("method" => "percentage", "amount" => "5000", "lines" => [{"label" => "Needs", "percent" => "50"}, {"label" => "Wants", "percent" => "30"}, {"label" => "Savings", "percent" => "20", "kind" => "savings"}]))
    assert pct.ok, pct.errors.inspect
    assert_equal %w[2500.00 1500.00 1000.00], pct.preview[:percentage][:allocations].map { |a| a[:planned] }
    over = @drafts.propose(trip_plan("method" => "percentage", "amount" => "5000", "lines" => [{"label" => "Needs", "percent" => "70"}, {"label" => "Wants", "percent" => "40"}]))
    assert_includes over.errors.map { |e| e[:code] }, "over_100"

    goal = @drafts.propose({"method" => "goal", "name" => "Emergency fund", "goal" => {"target_amount" => "6000", "contributed" => "1000", "target_date" => (Date.current + 300).iso8601, "frequency" => "monthly"}})
    assert goal.ok, goal.errors.inspect
    assert_equal "6000.00", goal.plan["amount"]
    assert_equal "5000.00", goal.preview[:goal][:remaining]
    assert goal.preview[:goal][:required_contribution]
    refute @drafts.propose({"method" => "goal"}).ok

    biz = @drafts.propose({"method" => "revenue_expense", "period" => "year", "forecast" => {"expected_revenue" => "10000", "cost_of_goods" => "4000", "fixed_operating_expenses" => "2000", "tax_reserve" => "1000"}})
    assert biz.ok, biz.errors.inspect
    assert_equal "4000.00", biz.preview[:revenue_expense][:operating_profit]
    assert_equal "3000.00", biz.preview[:revenue_expense][:net_cash_impact], "profit is distinguished from cash flow"

    refute @drafts.propose({"method" => "simple", "amount" => "100", "lines" => [{"label" => "x", "amount" => "1"}]}).ok
  end

  test "irregular income and unknown values are explicit" do
    result = @drafts.propose(trip_plan("funding" => {"income_stability" => "irregular", "expected_income" => "5000", "confirmed_funds" => "3000"},
      "lines" => [{"label" => "Visa fees", "source" => {"kind" => "unknown"}}]))
    assert result.ok, result.errors.inspect
    assert(result.warnings.any? { |w| w[:code] == "expected_not_confirmed" })
    refute result.activatable
    refute confirm(result, result.plan).ok, "unknown costs block activation"
    saved = confirm(result, result.plan, activate: false)
    assert saved.ok, "but the draft can be saved"
    assert_equal "draft", saved.budget.status
  end

  test "edit then confirm executes exactly the edited plan, once, and activates" do
    first = @drafts.propose(trip_plan)
    edited = first.plan.deep_dup
    edited["lines"][1]["amount"] = "1200.00"
    edited["lines"] << {"label" => "Rail pass", "amount" => "200"}
    revised = @drafts.revise(first.token, edited)
    assert revised.ok
    assert_equal "3800.00", revised.preview[:totals][:planned], "totals recalculate after the edit"

    refute confirm(first, edited).ok, "the old token does not confirm a different plan"
    assert_equal "stale_proposal", confirm(first, edited).code

    result = confirm(revised, revised.plan, key: "confirm-1")
    assert result.ok, result.inspect
    budget = result.budget
    assert_equal "active", budget.status
    assert_equal "Japan trip", budget.name
    assert_equal "envelope", budget[:method]
    assert_equal({"Flights" => 1500, "Hotels" => 1200, "Food" => 600, "Emergency fund" => 300, "Rail pass" => 200},
      budget.allocations.to_h { |a| [a.label, a.planned_amount.to_i] })
    assert_equal "savings", budget.allocations.find_by(label: "Emergency fund").kind

    replay = confirm(revised, revised.plan, key: "confirm-1")
    assert replay.ok
    assert replay.replayed
    assert_equal budget.id, replay.budget.id
    assert_equal 1, @user.finance_budgets.count, "replaying the confirmation never duplicates"
  end

  test "no mutation without explicit confirmation, and with a forged or missing token" do
    proposal = @drafts.propose(trip_plan)
    before = count
    [true, "true", 1, nil].each do |flag|
      next if flag == true
      assert_equal "confirmation_required", @drafts.confirm(token: proposal.token, plan: proposal.plan, idempotency_key: "k-12345678", confirmed: flag).code
    end
    assert_equal "invalid_token", @drafts.confirm(token: proposal.token + "x", plan: proposal.plan, idempotency_key: "k-12345678", confirmed: true).code
    tampered = proposal.plan.merge("amount" => "9000")
    assert_equal "stale_proposal", @drafts.confirm(token: proposal.token, plan: tampered, idempotency_key: "k-12345678", confirmed: true).code
    assert_equal before, count
  end

  test "reject and cancel never mutate" do
    proposal = @drafts.propose(trip_plan)
    before = count
    assert_equal "rejected", @drafts.reject(proposal.token).code
    assert_equal "cancelled", @drafts.cancel(proposal.token).code
    assert_equal before, count
  end

  test "proposals expire" do
    proposal = @drafts.propose(trip_plan)
    travel Finance::BudgetDrafts.ttl + 1.minute do
      result = confirm(proposal, proposal.plan)
      refute result.ok
      assert_equal "expired", result.code
      assert_equal "expired", @drafts.revise(proposal.token, proposal.plan).code
    end
    assert_equal 0, @user.finance_budgets.count
  end

  test "a proposal for one user can never be executed by another, or on another book or environment" do
    proposal = @drafts.propose(trip_plan)
    theirs = Finance::BudgetDrafts.new(@other)
    assert_equal "forbidden", confirm(proposal, proposal.plan, service: theirs).code
    assert_equal "forbidden", theirs.reject(proposal.token).code

    second_book = Finance::Book.create!(user: @user, name: "Business", base_currency: "USD", book_type: "business", default_book: false)
    assert_equal "wrong_book", confirm(proposal, proposal.plan, service: Finance::BudgetDrafts.new(@user, book: second_book)).code
    assert_raises(ArgumentError) { Finance::BudgetDrafts.new(@other, book: second_book) }

    begin
      previous, ENV["BILLIE_DB_ENV"] = ENV["BILLIE_DB_ENV"], "production"
      assert_equal "wrong_environment", confirm(proposal, proposal.plan).code
    ensure
      ENV["BILLIE_DB_ENV"] = previous
    end
    assert_equal 0, Finance::Budget.count
  end

  test "another user's project is refused as a scope, not leaked" do
    project = Finance::Project.create!(user: @other, name: "Theirs")
    result = @drafts.propose(trip_plan("scope" => "project:#{project.id}"))
    refute result.ok
    assert_includes result.errors, {field: "scope", code: "not_found"}
  end

  test "a scope that became taken after the preview is refused at confirmation" do
    proposal = @drafts.propose(trip_plan)
    Finance::BudgetActions.new(@user).create(scope: "", period: "year", amount: "100")
    result = confirm(proposal, proposal.plan)
    refute result.ok
    assert_equal "taken", result.errors.first[:code]
    assert_equal 1, @user.finance_budgets.count
  end

  test "save draft, load, edit, then activate a saved draft" do
    proposal = @drafts.propose(trip_plan)
    saved = confirm(proposal, proposal.plan, activate: false, key: "save-draft-1")
    assert saved.ok
    assert_equal "draft", saved.budget.status
    assert_equal [{id: saved.budget.id, name: "Japan trip", method: "envelope", period: "year", amount: "4000.00", currency: "USD",
                   version: @drafts.version_of(saved.budget)}], @drafts.drafts

    loaded = @drafts.load(saved.budget.id)
    assert loaded.ok, loaded.errors.inspect
    assert_equal "Flights", loaded.plan["lines"].first["label"]
    assert_equal "verified", loaded.plan["lines"].first.dig("source", "kind"), "sources survive saving"
    assert_equal ["7 days, 2 travelers"], loaded.plan["assumptions"]

    edited = loaded.plan.merge("amount" => "4500", "method" => "category")
    revised = @drafts.revise(loaded.token, edited)
    assert revised.ok, revised.errors.inspect
    replaced = confirm(revised, revised.plan, activate: false, key: "save-draft-2")
    assert replaced.ok, replaced.inspect
    assert_equal 1, @user.finance_budgets.count, "the edited draft replaces the saved one"
    assert_equal "category", replaced.budget[:method]

    assert_equal "stale_proposal", @drafts.activate(replaced.budget.id, expected_version: "old", confirmed: true).code
    assert_equal "confirmation_required", @drafts.activate(replaced.budget.id, expected_version: @drafts.version_of(replaced.budget), confirmed: false).code
    assert_equal "draft", replaced.budget.reload.status
    active = @drafts.activate(replaced.budget.id, expected_version: @drafts.version_of(replaced.budget), confirmed: true)
    assert active.ok, active.inspect
    assert_equal "active", active.budget.status
    assert @drafts.activate(replaced.budget.id, expected_version: "whatever", confirmed: true).replayed
    assert_equal "not_found", @drafts.load(replaced.budget.id).code, "an active budget is no longer a draft"
  end

  test "discard deletes only drafts, and only the version seen" do
    proposal = @drafts.propose(trip_plan)
    saved = confirm(proposal, proposal.plan, activate: false)
    assert_equal "stale_proposal", @drafts.discard(saved.budget.id, expected_version: "x").code
    assert @drafts.discard(saved.budget.id, expected_version: @drafts.version_of(saved.budget)).ok
    assert_equal 0, @user.finance_budgets.count

    active = Finance::BudgetActions.new(@user).create(scope: "", period: "month", amount: "100").budget
    assert_equal "not_draft", @drafts.discard(active.id, expected_version: @drafts.version_of(active)).code
    other_draft = confirm(Finance::BudgetDrafts.new(@other).propose(trip_plan), trip_plan, service: Finance::BudgetDrafts.new(@other), activate: false)
    assert_equal "not_found", @drafts.discard(other_draft.budget.id, expected_version: "x").code
  end

  test "undo removes a confirmed budget while unchanged, and refuses after a later edit or for another user" do
    proposal = @drafts.propose(trip_plan)
    result = confirm(proposal, proposal.plan)
    assert_equal "forbidden", Finance::BudgetDrafts.new(@other).undo(result.undo_token).code
    assert @drafts.undo(result.undo_token).ok
    assert_equal 0, @user.finance_budgets.count
    assert_equal "already_undone", @drafts.undo(result.undo_token).code

    proposal = @drafts.propose(trip_plan)
    result = confirm(proposal, proposal.plan)
    Finance::BudgetActions.new(@user).allocate(result.budget.id, label: "Food", amount: "700")
    assert_equal "changed_since", @drafts.undo(result.undo_token).code
    assert_equal 1, @user.finance_budgets.count

    travel 11.minutes do
      assert_equal "invalid_token", @drafts.undo(result.undo_token).code
    end
  end

  test "undoing a confirmation that replaced a saved draft restores the draft" do
    saved = confirm(proposal = @drafts.propose(trip_plan), proposal.plan, activate: false)
    loaded = @drafts.load(saved.budget.id)
    revised = @drafts.revise(loaded.token, loaded.plan.merge("amount" => "5000"))
    activated = confirm(revised, revised.plan)
    assert activated.ok
    restored = @drafts.undo(activated.undo_token)
    assert restored.ok
    assert_equal "draft", restored.budget.status
    assert_equal "4000.00", format("%.2f", restored.budget.amount)
    assert_equal 1, @user.finance_budgets.count
  end

  test "the same idempotency key with a different plan is a conflict, not a second budget" do
    a = @drafts.propose(trip_plan)
    assert confirm(a, a.plan, key: "same-key-1").ok
    b = @drafts.propose(trip_plan("period" => "month"))
    assert_equal "idempotency_conflict", confirm(b, b.plan, key: "same-key-1").code
    assert_equal 1, @user.finance_budgets.count
  end
end
