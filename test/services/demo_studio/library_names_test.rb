require "test_helper"

# A library workspace's default name fits the 60-character column without cutting a word (Demo Data Studio A-6:
# "... (London to New York" and "... LLC (Portlan").
class DemoStudio::LibraryNamesTest < ActiveSupport::TestCase
  test "library workspace names are whole words within 60 characters" do
    owner = create(:onboarded_user, usage_region: "US")
    names = DemoStudio::Library.all.keys.to_h { |key| [key, DemoStudio::Workspaces.build(owner: owner, params: {profile_key: key}).name] }
    names.each_value do |name|
      assert_operator name.length, :<=, 60, name
      assert_equal name.count("("), name.count(")"), "no half parenthesis: #{name}"
    end
    assert_equal "D1 Young Professional - Jordan Ellis (Chicago, IL)", names["library:D1"], "a name that fits is unchanged"
    assert_equal "D2 Global Professional - Sofia Marchetti", names["library:D2"]
    assert_equal "D4 Small Business Owner - Hearth & Grain Bakery LLC", names["library:D4"]
  end
end
