require "test_helper"

# The shipped synthetic library: only demo profiles D1-D7, every read verified against its manifest, and
# the test profiles T1-T6 (holdouts included) never present.
class DemoStudio::LibraryTest < ActiveSupport::TestCase
  test "ships exactly the demo profiles D1-D7 and no test or holdout profile" do
    assert_equal %w[D1 D2 D3 D4 D5 D6 D7], DemoStudio::Library.all.values.map(&:id)
    assert_empty Dir[DemoStudio::Library::ROOT.join("T*")]
    assert_empty Dir[DemoStudio::Library::ROOT.join("**", "*HOLDOUT*")]
    DemoStudio::Library.all.each_value do |profile|
      assert_equal "demo", profile.manifest["dataset_kind"]
      assert_equal false, profile.manifest["holdout"]
      assert profile.manifest["synthetic"]
    end
  end

  test "every shipped file matches its manifest checksum" do
    DemoStudio::Library.all.each_value do |profile|
      Dir[profile.dir.join("**", "*")].select { |path| File.file?(path) && !path.end_with?("manifest.json") }.each do |path|
        assert profile.read(Pathname(path).relative_path_from(profile.dir).to_s)
      end
    end
  end

  test "refuses a file the manifest does not list or whose bytes differ" do
    profile = DemoStudio::Library.fetch("library:D1")
    assert_raises(DemoStudio::Library::Invalid) { profile.read("../D2_global_professional/accounts.csv") }
    assert_raises(DemoStudio::Library::Invalid) { profile.read("evaluation/future_90_days.csv") }
    entry = profile.manifest["files"].find { |file| file["path"] == "accounts.csv" }
    original = entry["sha256"]
    entry["sha256"] = "0" * 64
    assert_raises(DemoStudio::Library::Invalid) { profile.read("accounts.csv") }
  ensure
    entry["sha256"] = original if entry
  end
end
