require "test_helper"

# Unit tests for the category.move BillieCommand handler (Categories redesign, NL layer):
# reparenting through Finance::Category#move_to! (the same model method
# Finance::CategoriesController#move calls), with an editable preview/confirm step and undo.
class CategoryMoveTest < ActiveSupport::TestCase
  include BillieCommand
  include BillieCommand::Handlers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    # Names deliberately outside packages/finance-core/schema/default-categories.json (seeded by
    # Category.create_for! via ensure_seeded!), so they cannot collide with a default category.
    @food = Finance::Category.create_for!(@user, name: "Freelance Gigs", kind: "expense")
    @coffee = Finance::Category.create_for!(@user, name: "Client Lunches", kind: "expense")
    @entertainment = Finance::Category.create_for!(@user, name: "Side Hustle", kind: "expense")
    @movies = Finance::Category.create_for!(@user, name: "Side Hustle Events", parent: "Side Hustle", kind: "expense")
    @context = ContextBuilder.new(@user).build(locale: "en")
    @resolver = Execution::EntityResolver.new(@user, @context)
    @urls = ->(name, **params) { "/#{name}?#{params.to_query}" }
  end

  def handler(klass) = klass.new(user: @user, context: @context, resolver: @resolver, urls: @urls)

  def command(id, params)
    cmd = Registry::Command.new(id: id, type: "mutation", description: id, params: [], risk: "medium", handler: id)
    Execution::Validator::Step.new(command: cmd, params: params, issues: [], ambiguities: [])
  end

  test "category.move reparents a top-level category and undo restores it" do
    step = command("category.move", {"category" => "Client Lunches", "new_parent" => "Freelance Gigs"})
    outcome = handler(CategoryMove).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    saved = handler(CategoryMove).execute(outcome)
    assert_equal @food.id, @coffee.reload.parent_id
    assert_equal @food.category_kind, @coffee.category_kind

    handler(CategoryMove).undo(saved.undo)
    assert_nil @coffee.reload.parent_id
  end

  test "category.move to the top level when new_parent is omitted" do
    step = command("category.move", {"category" => "Side Hustle Events"})
    outcome = handler(CategoryMove).prepare(step)
    assert outcome.card, outcome.clarifications.inspect
    handler(CategoryMove).execute(outcome)
    assert_nil @movies.reload.parent_id
  end

  test "category.move refuses creating a cycle" do
    step = command("category.move", {"category" => "Side Hustle", "new_parent" => "Side Hustle Events"})
    assert_raises(Base::Refused) { handler(CategoryMove).prepare(step) }
  end

  test "category.move refuses a no-op when the category is already under that parent" do
    @coffee.move_to!(@food)
    step = command("category.move", {"category" => "Client Lunches", "new_parent" => "Freelance Gigs"})
    assert_raises(Base::Refused) { handler(CategoryMove).prepare(step) }
  end

  test "category.move asks a clarifying question for an unknown category" do
    step = command("category.move", {"category" => "Nonexistent", "new_parent" => "Freelance Gigs"})
    outcome = handler(CategoryMove).prepare(step)
    assert outcome.clarify?
    assert_equal "category_unknown", outcome.clarifications.first[:code]
    assert_equal "category", outcome.clarifications.first[:field]
  end

  test "category.move asks a clarifying question for an unknown new_parent" do
    step = command("category.move", {"category" => "Client Lunches", "new_parent" => "Nonexistent"})
    outcome = handler(CategoryMove).prepare(step)
    assert outcome.clarify?
    assert_equal "new_parent", outcome.clarifications.first[:field]
  end
end
