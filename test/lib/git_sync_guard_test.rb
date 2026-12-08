require "test_helper"
require "open3"
require "tmpdir"
require "fileutils"

# Regression coverage for ops/lib/git-sync-guard.sh, the exact-path + exact-blob allowlist for
# ops/git-sync.sh's large-file (>5MB) gate. The gate exists to keep large binaries off GitHub by
# accident; this allowlist is a narrow, owner-authorized exception (one entry so far: the Reports
# 2.0 OFL-licensed Noto Sans CJK report font, docs/releases/2026-12-04-release-agent-closeout-handoff.md
# §4). These tests prove the exception cannot widen itself: a different file at the same path, or
# any other path, must still be rejected.
class GitSyncGuardTest < ActiveSupport::TestCase
  GUARD = Rails.root.join("ops/lib/git-sync-guard.sh").to_s
  REAL_FONT_PATH = "packages/reporting/assets/fonts/NotoSansCJK-Report-Regular.ttf"

  # The two HEAD tests need the repository's own git metadata. A bare `git archive` export has none, so they
  # skip with a reason there; ops/release_regression.sh exports into a throwaway git repository, where they run.
  def require_git_metadata!
    _out, _err, status = Open3.capture3("git", "-C", Rails.root.to_s, "rev-parse", "--verify", "-q", "HEAD")
    skip "no git metadata (archive export without .git); runs under ops/release_regression.sh and in a clone" unless status.success?
  end

  def run_guard(path, ref)
    Open3.capture3("bash", "-c", "source #{GUARD} && git_sync_large_file_allowed \"$1\" \"$2\"", "_", path, ref)
  end

  test "the real allowlisted font blob at HEAD is allowed" do
    require_git_metadata!
    _out, _err, status = run_guard(REAL_FONT_PATH, "HEAD")
    assert status.success?, "the production allowlist entry must match the real committed font blob"
  end

  test "the served Web Reports copy of the same font blob is allowed" do
    require_git_metadata!
    _out, _err, status = run_guard("public/reports-studio/fonts/NotoSansCJK-Report-Regular.ttf", "HEAD")
    assert status.success?, "the public copy must be the identical blob of the authorized font"
  end

  test "every allowlist entry names the one authorized font blob" do
    out, _err, status = Open3.capture3("bash", "-c", "source #{GUARD} && printf '%s\\n' \"$LARGE_FILE_ALLOWLIST\"")
    assert status.success?
    blobs = out.lines.map { |line| line.chomp.split("\t", 2).last }.reject(&:empty?)
    assert_equal ["449ee32aefb69bc373557387e9df9e2d44dbd5b9"], blobs.uniq
  end

  test "an unrelated path is never allowlisted" do
    _out, _err, status = run_guard("some/other/large-file.bin", "HEAD")
    refute status.success?
  end

  test "a different file committed at the allowlisted path is rejected (no silent swap)" do
    Dir.mktmpdir do |dir|
      Dir.chdir(dir) do
        system("git", "init", "--quiet", exception: true)
        system("git", "config", "user.email", "test@example.com", exception: true)
        system("git", "config", "user.name", "Test", exception: true)
        FileUtils.mkdir_p(File.dirname(REAL_FONT_PATH))
        File.binwrite(REAL_FONT_PATH, "not the real font, just a fixture" * 200_000)
        system("git", "add", REAL_FONT_PATH, exception: true)
        system("git", "commit", "--quiet", "-m", "fixture", exception: true)

        _out, _err, status = run_guard(REAL_FONT_PATH, "HEAD")
        refute status.success?, "a different blob at the allowlisted path must not be allowed through"
      end
    end
  end
end
