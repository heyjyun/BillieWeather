require "test_helper"

# Unit tests for the tag.create and tag.apply BillieCommand handlers (Categories redesign, NL layer):
# Finance::Tag creation, and bulk tag-apply through the same editable preview/confirm step every
# other bulk write uses. No real AI call is involved: a Step is built directly against a real
# Context/EntityResolver, following the pattern in recurring_handlers_test.rb.
class TagHandlersTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers

  # Finance::Tag#account_tags (db/migrate/20261202242000_create_finance_account_tags.rb) is mid-flight
  # on another claimed session as of 2026-12-02 (model association already on main; the table is not
  # yet in db/schema.rb, which this task must not touch or migrate). Tag#destroy! (used by this
  # handler's undo) cascades through that association regardless, so it is created here, idempotently
  # and only in the local test database, purely so this unrelated test file can run; remove once the
  # other session's migration lands in db/schema.rb.
  unless ActiveRecord::Base.connection.table_exists?(:finance_account_tags)
    ActiveRecord::Base.connection.create_table :finance_account_tags, primary_key: [:account_id, :tag_id], force: :cascade do |t|
      t.bigint :account_id, null: false
      t.bigint :tag_id, null: false
      t.bigint :user_id, null: false
    end
  end

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    @statement = Finance::Statement.create!(user: @user, filename: "tags.csv", currency: "USD", sha256: "a" * 64, transaction_count: 10)
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}?#{params.to_query}" }
  end

  def handler(klass) = klass.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  def command(id, params)
    cmd = Registry::Command.new(id: id, type: "mutation", description: id, params: [], risk: "medium", handler: id)
    Execution::Validator::Step.new(command: cmd, params: params, issues: [], ambiguities: [])
  end

  def transaction(booked_on, description, amount)
    Finance::Transaction.create!(user: @user, statement: @statement, booked_on: booked_on, description: description, amount: amount, category: "Uncategorized")
  end

  # ---------------------------------------------------------------- tag.create

  test "tag.create makes a new tag and undo removes it" do
    step = command("tag.create", {"name" => "MBA"})
    outcome = handler(TagCreate).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(TagCreate).execute(outcome)
    tag = Finance::Tag.find_by(user_id: @user.id, name: "MBA")
    assert tag

    handler(TagCreate).undo(saved.undo)
    assert_nil Finance::Tag.find_by(id: tag.id)
  end

  test "tag.create refuses a name that already exists (case-insensitive)" do
    Finance::Tag.create!(user: @user, name: "Study")
    step = command("tag.create", {"name" => "study"})
    assert_raises(Base::Refused) { handler(TagCreate).prepare(step) }
  end

  test "tag.create undo refuses once the tag is in use" do
    step = command("tag.create", {"name" => "MBA"})
    saved = handler(TagCreate).execute(handler(TagCreate).prepare(step))
    tag = Finance::Tag.find_by(user_id: @user.id, name: "MBA")
    entry = transaction("2026-12-01", "Starbucks", "-6.50")
    Finance::TransactionTag.create!(transaction_id: entry.id, tag_id: tag.id)

    assert_raises(Base::Conflict) { handler(TagCreate).undo(saved.undo) }
    assert Finance::Tag.exists?(tag.id)
  end

  # ---------------------------------------------------------------- tag.apply

  test "tag.apply asks a clarifying question for an unknown tag when creation was not requested" do
    transaction("2026-12-01", "Starbucks", "-6.50")
    step = command("tag.apply", {"tag" => "Study", "query" => "Starbucks"})
    outcome = handler(TagApply).prepare(step)
    assert outcome.clarify?
    assert_equal "tag_unknown", outcome.clarifications.first[:code]
  end

  test "tag.apply creates the tag only when explicitly asked, and bulk-tags matching transactions through an editable preview" do
    in_period = transaction("2026-12-05", "Starbucks Coffee", "-6.50")
    also_in_period = transaction("2026-12-10", "STARBUCKS #4821", "-4.25")
    out_of_period = transaction("2026-11-20", "Starbucks Coffee", "-5.00")
    other_merchant = transaction("2026-12-06", "Whole Foods", "-32.00")

    period = [Date.new(2026, 12, 1), Date.new(2026, 12, 31), "this_month"]
    step = command("tag.apply", {"tag" => "Study", "query" => "Starbucks", "period" => period, "create_tag" => "yes"})
    outcome = handler(TagApply).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    assert_equal 2, outcome.data[:transaction_ids].size
    assert_equal [in_period.id, also_in_period.id].sort, outcome.data[:transaction_ids].sort

    saved = handler(TagApply).execute(outcome)
    tag = Finance::Tag.find_by(user_id: @user.id, name: "Study")
    assert tag
    assert_equal [in_period.id, also_in_period.id].sort, Finance::TransactionTag.where(tag_id: tag.id).pluck(:transaction_id).sort
    assert_not Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: out_of_period.id)
    assert_not Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: other_merchant.id)

    # One-off edit, not a standing rule: no merchant/category rule, tag rule, or knowledge row is ever
    # created by this command without an explicit `always: yes` (consistent with
    # Finance::SmartCommand::WriteHandlers' own "a command does not remember merchant rules" behavior
    # for bulk category edits).
    assert_equal 0, Finance::MerchantRule.where(user_id: @user.id).count
    assert_equal 0, Finance::KnowledgeRevision.where(user_id: @user.id).count
    assert_equal 0, Finance::TagRule.where(user_id: @user.id).count
    assert_equal false, outcome.card[:rule][:standing]

    handler(TagApply).undo(saved.undo)
    assert_equal 0, Finance::TransactionTag.where(tag_id: tag.id).count
    assert_nil Finance::Tag.find_by(id: tag.id)
  end

  # ---------------------------------------------------------------- tag.apply with always: yes

  test "tag.apply with always: yes creates a standing rule and sweeps every matching transaction, not just the period's" do
    in_period = transaction("2026-12-05", "Starbucks", "-6.50")
    out_of_period = transaction("2026-11-20", "Starbucks", "-5.00")

    period = [Date.new(2026, 12, 1), Date.new(2026, 12, 31), "this_month"]
    step = command("tag.apply", {"tag" => "Study", "query" => "Starbucks", "period" => period, "create_tag" => "yes", "always" => "yes"})
    outcome = handler(TagApply).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    assert_equal 1, outcome.data[:transaction_ids].size
    assert_equal "starbucks", outcome.data[:rule_merchant_key]
    assert outcome.card[:rule][:standing]
    assert_equal "starbucks", outcome.card[:rule][:merchant_key]

    saved = handler(TagApply).execute(outcome)
    tag = Finance::Tag.find_by(user_id: @user.id, name: "Study")
    rule = Finance::TagRule.find_by(user_id: @user.id, tag_id: tag.id)
    assert rule
    assert_equal "starbucks", rule.merchant_key

    # The one-off batch tagged only the in-period match; creating the rule also swept the out-of-period
    # one in the same pass (the rule has no period — it is about the merchant, going forward).
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: in_period.id)
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: out_of_period.id)

    handler(TagApply).undo(saved.undo)
    assert_nil Finance::TagRule.find_by(id: rule.id)
    assert_equal 0, Finance::TransactionTag.where(tag_id: tag.id).count
    assert_nil Finance::Tag.find_by(id: tag.id)
  end

  test "tag.apply with always: yes does not create a rule when the match spans more than one merchant" do
    transaction("2026-12-05", "Starbucks", "-6.50")
    whole_foods = transaction("2026-12-06", "Whole Foods", "-32.00")
    # An empty query skips resolver.transactions' ILIKE filter entirely (EntityResolver#transactions),
    # matching every transaction regardless of merchant — exactly the ambiguous case "always" must
    # refuse to turn into a rule.
    step = command("tag.apply", {"tag" => "Study", "query" => "", "create_tag" => "yes", "always" => "yes"})
    outcome = handler(TagApply).prepare(step)
    assert outcome.card
    refute outcome.card[:rule][:standing]
    assert_equal "ambiguous_merchant", outcome.card[:rule][:reason]
    assert_nil outcome.data[:rule_merchant_key]

    handler(TagApply).execute(outcome)
    assert_equal 0, Finance::TagRule.where(user_id: @user.id).count
    tag = Finance::Tag.find_by(user_id: @user.id, name: "Study")
    # The one-off tagging itself still happened for every match, standing rule or not.
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: whole_foods.id)
  end

  test "tag.apply with always: yes reuses an existing identical rule instead of duplicating it" do
    transaction("2026-12-05", "Starbucks", "-6.50")
    tag = Finance::Tag.create!(user: @user, name: "Study")
    existing_rule = Finance::TagRule.create!(user: @user, tag: tag, merchant_key: "starbucks")

    step = command("tag.apply", {"tag" => "Study", "query" => "Starbucks", "always" => "yes"})
    outcome = handler(TagApply).prepare(step)
    saved = handler(TagApply).execute(outcome)
    assert_equal 1, Finance::TagRule.where(user_id: @user.id).count

    handler(TagApply).undo(saved.undo)
    # A rule this command did not create must survive its undo.
    assert Finance::TagRule.exists?(existing_rule.id)
  end

  test "tag.apply reuses an existing tag without create_tag and does not recreate it" do
    tag = Finance::Tag.create!(user: @user, name: "Study")
    entry = transaction("2026-12-05", "Starbucks Coffee", "-6.50")
    step = command("tag.apply", {"tag" => "study", "query" => "Starbucks"})
    outcome = handler(TagApply).prepare(step)
    assert outcome.card
    assert_not outcome.data[:create_tag]
    saved = handler(TagApply).execute(outcome)
    assert_equal 1, Finance::Tag.where(user_id: @user.id, name: "Study").count
    assert Finance::TransactionTag.exists?(tag_id: tag.id, transaction_id: entry.id)

    handler(TagApply).undo(saved.undo)
    assert Finance::Tag.exists?(tag.id), "an existing tag that was not created by this command must survive undo"
  end

  test "tag.apply refuses a no-op when every matching transaction already has the tag" do
    tag = Finance::Tag.create!(user: @user, name: "Study")
    entry = transaction("2026-12-05", "Starbucks Coffee", "-6.50")
    Finance::TransactionTag.create!(transaction_id: entry.id, tag_id: tag.id)

    step = command("tag.apply", {"tag" => "Study", "query" => "Starbucks"})
    assert_raises(Base::Refused) { handler(TagApply).prepare(step) }
  end

  test "tag.apply refuses when nothing matches the query" do
    step = command("tag.apply", {"tag" => "Study", "query" => "Nonexistent Merchant", "create_tag" => "yes"})
    assert_raises(Base::Refused) { handler(TagApply).prepare(step) }
  end
end
