require "test_helper"
require "open3"

# Regression coverage for ops/lib/stable-guard.sh (owner decision 2026-12-04: a second physical Mac is
# no longer required to build Stable safely -- see docs/dual-mac/SINGLE_MAC_BUILD_USER.md). These are
# the checks that actually prevent a Stable build from being able to authenticate real accounts against
# Development (the Stable 0.9.0 build 179 incident this guard exists to prevent). This test proves they
# work against synthetic fixtures, and proves the specific assumption the single-Mac architecture
# depends on: the independence check is scoped to $HOME, not to the physical machine, so a second local
# macOS user account on the same Mac gives exactly the same guarantee a second physical Mac did.
class StableGuardTest < ActiveSupport::TestCase
  GUARD = Rails.root.join("ops/lib/stable-guard.sh").to_s

  def run_guard(function, *args, env: {})
    Open3.capture3(env, "bash", "-c", "source #{GUARD} && #{function} \"$@\"", "_", *args)
  end

  test "stable_home_independent is true only when $HOME has never held the real app's data" do
    Dir.mktmpdir do |clean_home|
      _out, _err, status = run_guard("stable_home_independent", env: {"HOME" => clean_home})
      assert status.success?, "a fresh $HOME must look independent"
    end
    Dir.mktmpdir do |dirty_home|
      data_dir = File.join(dirty_home, "Library/Application Support/com.billieweather.client")
      FileUtils.mkdir_p(data_dir)
      File.write(File.join(data_dir, "billieweather.db"), "not a real ledger, just a fixture")
      _out, _err, status = run_guard("stable_home_independent", env: {"HOME" => dirty_home})
      refute status.success?, "a $HOME that has the shipped app's data must never pass"
    end
  end

  test "the independence check depends on $HOME, not on which machine it runs on" do
    # The premise the single-Mac architecture relies on: the exact same check, run twice on the exact
    # same machine, gives a different answer purely because $HOME differs -- which is exactly what a
    # second local macOS user account provides, with no change to this script.
    Dir.mktmpdir do |home_a|
      Dir.mktmpdir do |home_b|
        data_dir = File.join(home_a, "Library/Application Support/com.billieweather.client")
        FileUtils.mkdir_p(data_dir)
        File.write(File.join(data_dir, "billieweather.db"), "fixture")
        _out, _err, status_a = run_guard("stable_home_independent", env: {"HOME" => home_a})
        _out, _err, status_b = run_guard("stable_home_independent", env: {"HOME" => home_b})
        refute status_a.success?, "the \"dirty\" \$HOME must fail"
        assert status_b.success?, "the clean \$HOME, on the same machine, must still pass"
      end
    end
  end

  test "STABLE_FORBIDDEN names the real Development/localhost identifiers" do
    forbidden = Open3.capture3("bash", "-c", "source #{GUARD} && printf '%s\\n' \"${STABLE_FORBIDDEN[@]}\"").first.split("\n")
    %w[localhost:3000 localhost:8100 neon.tech BILLIE_ALLOW_LOCAL_SERVERS billieweather_development].each do |must|
      assert_includes forbidden, must
    end
  end

  test "stable_scan_bundle rejects every forbidden development identifier" do
    forbidden = Open3.capture3("bash", "-c", "source #{GUARD} && printf '%s\\n' \"${STABLE_FORBIDDEN[@]}\"").first.split("\n")
    forbidden.each do |pattern|
      Dir.mktmpdir do |app|
        contents_dir = File.join(app, "Contents/Resources")
        FileUtils.mkdir_p(contents_dir)
        File.write(File.join(contents_dir, "app.asar"), "binary blob containing #{pattern} somewhere inside")
        out, _err, status = run_guard("stable_scan_bundle", app)
        refute status.success?, "expected stable_scan_bundle to reject '#{pattern}'"
        assert_match(/forbidden '#{Regexp.escape(pattern)}'/, out)
      end
    end
  end

  test "stable_scan_bundle passes a bundle naming only the pinned Production origins" do
    Dir.mktmpdir do |app|
      contents_dir = File.join(app, "Contents/Resources")
      FileUtils.mkdir_p(contents_dir)
      File.write(File.join(contents_dir, "app.asar"),
        "a clean build talking only to https://api.billieweather.com and https://id.billieweather.com")
      _out, _err, status = run_guard("stable_scan_bundle", app)
      assert status.success?
    end
  end

  test "stable_scan_dist rejects a frontend build naming a Development endpoint" do
    Dir.mktmpdir do |dist|
      File.write(File.join(dist, "index.js"), "fetch('http://localhost:8100/v1/config')")
      out, _err, status = run_guard("stable_scan_dist", dist)
      refute status.success?
      assert_match(/forbidden 'localhost:8100'/, out)
    end
  end

  test "stable_scan_dist fails closed when there is no frontend build at all" do
    Dir.mktmpdir do |root|
      missing = File.join(root, "does-not-exist")
      out, _err, status = run_guard("stable_scan_dist", missing)
      refute status.success?
      assert_match(/no frontend build/, out)
    end
  end
end
