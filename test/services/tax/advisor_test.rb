require "test_helper"

class Tax::AdvisorTest < ActiveSupport::TestCase
  setup do
    @user = create(:onboarded_user)
    @store = Tax::WorkspaceStore.new(@user)
    @subject_id = @store.load.active_subject["id"]
  end

  test "adds a contact and lists it only for its own subject" do
    workspace = @store.load
    other_subject = workspace.add_subject(kind: "business", name: "Side LLC")["id"]
    row = Tax::Advisor.add!(workspace, subject_id: @subject_id, name: "Jamie Lin", firm: "Lin Tax LLC",
      contact_method: "email", contact_value: "jamie@example.com", note: "Handles federal and state")
    assert_equal "Jamie Lin", row["name"]
    assert_equal "Lin Tax LLC", row["firm"]
    assert_equal [row], Tax::Advisor.contacts(workspace, @subject_id)
    assert_empty Tax::Advisor.contacts(workspace, other_subject)
  end

  test "refuses a blank name or an unknown contact method" do
    workspace = @store.load
    assert_raises(ArgumentError) { Tax::Advisor.add!(workspace, subject_id: @subject_id, name: "  ") }
    assert_raises(ArgumentError) { Tax::Advisor.add!(workspace, subject_id: @subject_id, name: "Jamie", contact_method: "carrier_pigeon") }
    assert_empty workspace.advisors
  end

  test "removes a contact, scoped to its own subject" do
    workspace = @store.load
    other_subject = workspace.add_subject(kind: "business", name: "Side LLC")["id"]
    row = Tax::Advisor.add!(workspace, subject_id: @subject_id, name: "Jamie Lin")
    assert_raises(ActiveRecord::RecordNotFound) { Tax::Advisor.remove!(workspace, subject_id: other_subject, id: row["id"]) }
    assert_equal 1, workspace.advisors.length
    Tax::Advisor.remove!(workspace, subject_id: @subject_id, id: row["id"])
    assert_empty workspace.advisors
  end

  test "caps the number of saved contacts per subject" do
    workspace = @store.load
    20.times { |i| Tax::Advisor.add!(workspace, subject_id: @subject_id, name: "Advisor #{i}") }
    assert_raises(ArgumentError) { Tax::Advisor.add!(workspace, subject_id: @subject_id, name: "One too many") }
    assert_equal 20, workspace.advisors.length
  end
end
