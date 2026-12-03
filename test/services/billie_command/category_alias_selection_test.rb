require "test_helper"

class BillieCommandCategoryAliasSelectionTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user, usage_region: "US")
  end

  test "Latin words require boundaries and longer personal phrases take precedence" do
    art = shortcut("art", "Entertainment")
    course = shortcut("art class", "Education")
    assert_equal "Groceries", params_for("spent $20 on groceries at Mart")["category_hint"]
    assert_equal 0, art.reload.uses
    assert_equal "Entertainment", params_for("spent $20 on art")["category_hint"]
    assert_equal "Education", params_for("spent $20 on art class")["category_hint"]
    assert_equal 1, art.reload.uses
    assert_equal 1, course.reload.uses
  end

  test "conflicting independent aliases do not select a category based on insertion order" do
    studio = shortcut("atelier", "Shopping")
    music = shortcut("concert", "Entertainment")
    params_for("spent $20 on concert and atelier")
    assert_equal 0, studio.reload.uses
    assert_equal 0, music.reload.uses
  end

  private

  def shortcut(key, value)
    BillieCommand::Preference.create!(user: @user, kind: "category_alias", key: key, value: value, status: "confirmed", provenance: "explicit")
  end

  def params_for(text)
    context = BillieCommand::ContextBuilder.new(@user).build(locale: "en")
    parser = BillieCommand::SystemOne::Parser.new(user: @user, context: context)
    parser.parse(BillieCommand::Normalizer.call(text)).plan.fetch("steps").sole.fetch("parameters")
  end
end
