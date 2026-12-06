require "test_helper"

# Billie in the Tax Department (Tax::Assistant): Natural Language to Answer never writes; Natural Language to Action
# only creates a pending proposal; confirming applies the person's edits, re-validated; AI only with consent.
class Tax::AssistantTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @year = 2025
    @store = Tax::WorkspaceStore.new(@user)
  end

  def assistant = Tax::Assistant.new(user: @user, store: @store, subject_id: Tax::Workspace::PRIMARY_SUBJECT_ID, tax_year: @year, today: Date.new(2025, 6, 1))

  def profile = Tax::Profile.new(@store.load, tax_year: @year)

  def with_singleton(object, name, implementation)
    original = object.method(name)
    object.define_singleton_method(name, &implementation)
    yield
  ensure
    object.define_singleton_method(name, original)
  end

  def us_single_60k!
    @store.update(action: "seed") do |ws|
      p = Tax::Profile.new(ws, tax_year: @year)
      p.set!("residency.country", "US", source: "user_input", year_scope: :all)
      p.set!("filing.status", "single", source: "user_input")
      p.set!("income.employment", true, source: "user_input")
      p.set!("income.employment.annual_amount", "60000", source: "user_input")
      p.set!("income.self_employment", false, source: "user_input")
      nil
    end
  end

  def transaction(description, amount, category, kind: amount.positive? ? "income" : "expense")
    @statement ||= Finance::Statement.create!(user: @user, filename: "t.csv", currency: "USD", sha256: "d" * 64, transaction_count: 1)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: Date.new(@year, 3, 10), description: description, amount: amount, category: category, kind: kind)
  end

  test "questions are answered from the deterministic estimate and never write" do
    us_single_60k!
    revision = @store.load.revision
    result = assistant.ask("How much tax will I owe this year?")
    assert_equal "answer", result.kind
    assert_equal "estimate", result.answer["topic"]
    assert_equal "estimate", result.answer["status"]
    total = Tax::Assessment.new(profile, summary: assistant.summary, today: Date.new(2025, 6, 1)).call.dig("results", "total_tax")
    assert_equal "5071.50", total
    assert_match "5,071.50", result.answer["text"]
    assert result.answer["sources"].all? { |src| src["url"].start_with?("https://") }
    assert_equal I18n.t("billie.tax.common.disclaimer"), result.answer["disclaimer"]
    assert_equal revision, @store.load.revision, "answers never create a revision"
  end

  test "each question topic has its own answer; missing information is listed, never shown as zero" do
    result = assistant.ask("What information is still missing?")
    assert_equal "missing", result.answer["topic"]
    assert_includes result.answer["missing"], I18n.t("billie.tax.facts.residency_country.label")
    assert result.answer["lines"].all? { |row| row["value"] == I18n.t("billie.tax.common.unknown") }
    assert_equal "incomplete", assistant.ask("How much will I owe?").answer["status"]
    us_single_60k!
    assert_equal "calculation", assistant.ask("Explain why the tax is this amount").answer["topic"]
    assert_equal "obligations", assistant.ask("When is the quarterly deadline?").answer["topic"]
    assert_equal "deductions", assistant.ask("Which deductions can I take?").answer["topic"]
    assert_equal "readiness", assistant.ask("Am I ready to prepare my tax return?").answer["topic"]
    filing = assistant.ask("Can I e-file my tax return here?")
    assert_equal "filing", filing.answer["topic"]
    assert_match(/\d+%/, filing.answer["text"])
    assert_equal "tax_filing", filing.answer["links"].first["page"]
    advisor = assistant.ask("Can my CPA see my records?")
    assert_equal "advisor", advisor.answer["topic"]
    assert_match "haven't saved an advisor", advisor.answer["text"]
    assert_equal "tax_advisor", advisor.answer["links"].first["page"]
  end

  test "an unsupported jurisdiction is explained with its authority, never calculated" do
    @store.update(action: "seed") { |ws| Tax::Profile.new(ws, tax_year: @year).set!("residency.country", "JP", source: "user_input", year_scope: :all) }
    answer = assistant.ask("How much tax do I owe?").answer
    assert_equal "unsupported", answer["status"]
    assert_empty answer["lines"]
    assert answer["links"].first["url"].start_with?("https://")
  end

  test "profile changes become a pending proposal; confirming applies edits and leaves out unticked items" do
    result = assistant.ask("I live in the US, I'm married and I started freelancing")
    assert_equal "proposal", result.kind
    proposal = result.proposal
    assert_equal "profile.update", proposal["action"]
    refs = proposal["items"].map { |item| item["ref"] }
    assert_includes refs, "income.self_employment"
    assert_nil profile.value("income.self_employment"), "nothing changes before confirmation"
    country = proposal["items"].find { |item| item["ref"] == "residency.country" }
    assert_equal "enum", country["type"]
    assert country["options"].any? { |option| option["value"] == "US" }

    edits = {"household.married" => {"selected" => false}, "residency.country" => {"value" => "US", "selected" => true}}
    applied = assistant.confirm(proposal["id"], edits: edits, expected_revision: proposal["revision"])
    assert_equal "applied", applied["status"]
    assert profile.true?("income.self_employment")
    assert_nil profile.value("household.married"), "an unticked item is not applied"
    assert_equal "user_confirmation", profile.fact("income.self_employment").dig("provenance", "source")
    assert_raises(ActiveRecord::RecordNotFound) { assistant.confirm(proposal["id"]) }
  end

  test "an edited value is re-validated before it is applied" do
    proposal = assistant.ask("I have 2 kids").proposal
    item = proposal["items"].find { |row| row["ref"] == "household.dependents" }
    assert item
    assert_raises(Tax::Profile::InvalidValue) { assistant.confirm(proposal["id"], edits: {"household.dependents" => {"value" => "-4"}}) }
    assert_nil profile.value("household.dependents")
    assistant.confirm(proposal["id"], edits: {"household.dependents" => {"value" => "3"}})
    assert_equal 3, profile.value("household.dependents")
  end

  test "transaction review: suggested treatments become an editable proposal; confirmed mappings count, others don't" do
    us_single_60k!
    design = transaction("Design client", 2000, "Side income")
    laptop = transaction("Design software", -1200, "Software & services")
    lunch = transaction("Lunch", -20, "Restaurants")
    result = assistant.ask("Review my transactions for tax")
    assert_equal "proposal", result.kind
    proposal = result.proposal
    assert_equal "transaction.review", proposal["action"]
    refs = proposal["items"].map { |item| item["ref"] }
    assert_includes refs, design.id.to_s
    assert_empty @store.load.mappings, "nothing confirmed before the person confirms"

    edits = {design.id.to_s => {"value" => "self_employment_income"}, laptop.id.to_s => {"value" => "business_expense"}, lunch.id.to_s => {"selected" => false}}
    assistant.confirm(proposal["id"], edits: edits)
    mappings = @store.load.mappings
    assert_equal "self_employment_income", mappings.dig(design.id.to_s, "tax_class")
    assert_equal "confirmed", mappings.dig(design.id.to_s, "review_status")
    assert_equal "business_expense", mappings.dig(laptop.id.to_s, "tax_class")
    assert_nil mappings[lunch.id.to_s], "an unticked transaction stays unconfirmed"
    again = @store.update(action: "x") do |ws|
      Tax::Proposals.create_review!(ws, subject_id: Tax::Workspace::PRIMARY_SUBJECT_ID, tax_year: @year, items: [{"transaction_id" => lunch.id, "tax_class" => "personal"}], source: "records")
    end
    assert_raises(Tax::Profile::InvalidValue) { assistant.confirm(again["id"], edits: {lunch.id.to_s => {"value" => "made_up_class"}}) }
    assert_nil @store.load.mappings[lunch.id.to_s], "an invalid edit applies nothing"
  end

  test "transaction review never reaches another account's transactions" do
    other = create(:onboarded_user)
    statement = Finance::Statement.create!(user: other, filename: "o.csv", currency: "USD", sha256: "e" * 64, transaction_count: 1)
    theirs = Finance::Transaction.create!(user: other, statement: statement, booked_on: Date.new(@year, 2, 1), description: "Theirs", amount: 500, category: "Side income", kind: "income")
    proposal = @store.update(action: "x") do |ws|
      Tax::Proposals.create_review!(ws, subject_id: Tax::Workspace::PRIMARY_SUBJECT_ID, tax_year: @year, items: [{"transaction_id" => theirs.id, "tax_class" => "business_income"}], source: "records")
    end
    assert_empty assistant.present(proposal)["items"]
    assistant.confirm(proposal["id"])
    assert_empty @store.load.mappings
  end

  test "scenario: the what-if is answered now and saved only after confirmation, with the edited amount" do
    @store.update(action: "seed") do |ws|
      p = Tax::Profile.new(ws, tax_year: @year)
      p.set!("residency.country", "US", source: "user_input", year_scope: :all)
      p.set!("filing.status", "single", source: "user_input")
      p.set!("income.employment", false, source: "user_input")
      p.set!("income.self_employment", true, source: "user_input")
      p.set!("income.self_employment.annual_net", "50000", source: "user_input")
      nil
    end
    result = assistant.ask("What if I buy a $3,000 laptop for my business?")
    assert_equal "proposal", result.kind
    assert_equal "scenario.create", result.proposal["action"]
    assert_equal "business_expense", result.proposal["items"].find { |i| i["ref"] == "type" }["value"]
    assert_equal "3000.00", result.proposal["items"].find { |i| i["ref"] == "amount" }["value"]
    assert BigDecimal(result.answer["lines"].find { |l| l["label"] == I18n.t("billie.tax.assistant.lines.tax_change") }["value"].delete("^0-9.-")).negative?
    assert_empty @store.load.scenarios
    assistant.confirm(result.proposal["id"], edits: {"amount" => {"value" => "2500"}, "name" => {"value" => "New laptop"}})
    scenario = @store.load.scenarios.last
    assert_equal ["business_expense", "2500.00", "New laptop"], scenario.values_at("type", "amount", "name")
  end

  test "an ambiguous scenario asks a clarifying question instead of guessing" do
    assert_equal "clarification", assistant.ask("What if I buy a new laptop for work?").kind
    assert_equal "clarification", assistant.ask("What if things change next year?").kind
    assert_equal "6000.00", assistant.ask("What if I contribute 6000 dollars to my 401k?").proposal["items"].find { |i| i["ref"] == "amount" }["value"]
  end

  test "unclear text gets a clarification, empty text is refused, a dismissed proposal is never applied" do
    assert_equal "clarification", assistant.ask("bananas").kind
    assert_equal "clarification", assistant.ask("   ").kind
    proposal = assistant.ask("I rent out an apartment").proposal
    assistant.dismiss(proposal["id"])
    assert_nil profile.value("income.rental")
    assert_raises(ActiveRecord::RecordNotFound) { assistant.confirm(proposal["id"]) }
  end

  test "a stale revision is refused when a proposal would be saved" do
    @store.update(action: "a") { |_| nil }
    assert_raises(Tax::WorkspaceStore::Conflict) { assistant.ask("I started freelancing", expected_revision: 0) }
  end

  test "AI is never called without consent; with consent it only adds a labelled explanation, amounts stay deterministic" do
    us_single_60k!
    calls = 0
    with_singleton(Ai::Gateway, :complete, ->(**) {
      calls += 1
      raise Ai::Error, :not_configured
    }) do
      assistant.ask("Which deductions can I take?")
      assistant.ask("I started freelancing")
      assert_equal 0, calls, "no consent, no AI request"
    end
    fake = Struct.new(:text, :provider_name).new("Half of self-employment tax reduces income. Check official guidance.", "Synthetic")
    with_singleton(Tax::Language::AiAnswerer, :available?, ->(_user) { true }) do
      sent = nil
      with_singleton(Ai::Gateway, :complete, ->(user:, request:, **) {
        calls += 1
        sent = request.messages.to_s
        fake
      }) do
        answer = assistant.ask("Which deductions can I take?", ai_consent: true).answer
        assert_equal 1, calls
        assert_no_match(/#{Regexp.escape(@user.email)}/, sent, "no identifiers are sent")
        assert_equal fake.text, answer["explanation"]
        assert_equal "Synthetic", answer["ai_provider"]
        assert answer["lines"].all? { |row| row["label"].present? }
      end
    end
  end
end
