# Tax Department storage checks (docs/architecture/tax-department.md, "Data architecture"). Read-only.
#
#   bin/rails tax:storage:reconcile   compares the interim rows (finance_insights kind "tax_workspace") with the
#                                     dedicated tables per account: every interim revision must exist with the same
#                                     document digest, and the current document must be the newest one
#   bin/rails tax:storage:verify      recomputes every account's revision digests and hash chain
#
# Output holds counts and account ids only (never documents or names). Exit status 1 on any mismatch.
namespace :tax do
  namespace :storage do
    desc "Compare the interim Tax workspace rows with the dedicated Tax tables (read-only)"
    task reconcile: :environment do
      interim = ActiveRecord::Base.connection.select_all(<<~SQL).to_a
        SELECT user_id, content FROM finance_insights WHERE kind = 'tax_workspace' ORDER BY user_id, generated_at, id
      SQL
      by_user = interim.group_by { |row| row["user_id"] }
      mismatches = []
      revisions_checked = 0
      by_user.each do |user_id, rows|
        expected = {}
        rows.each do |row|
          document = row["content"].is_a?(String) ? JSON.parse(row["content"]) : row["content"]
          next unless document.is_a?(Hash) && document["format"].to_i == 1 && document["revision"].to_i.positive?
          expected[document["revision"].to_i] = Tax::WorkspaceRecord.digest(document)
        end
        stored = Tax::WorkspaceRevision.where(user_id: user_id).pluck(:revision, :document_digest).to_h
        expected.each do |number, digest|
          revisions_checked += 1
          # Revisions pruned later (beyond KEEP_REVISIONS) are absent by design only when newer ones exist.
          next if stored[number].nil? && stored.keys.any? && number < stored.keys.min
          mismatches << "user #{user_id} revision #{number}" unless stored[number] == digest
        end
        record = Tax::WorkspaceRecord.find_by(user_id: user_id)
        newest = expected.keys.max
        mismatches << "user #{user_id} current" unless newest.nil? || (record && record.revision >= newest)
      end
      puts "tax:storage:reconcile interim_accounts=#{by_user.size} interim_revisions=#{revisions_checked} " \
           "workspaces=#{Tax::WorkspaceRecord.count} revisions=#{Tax::WorkspaceRevision.count} mismatches=#{mismatches.size}"
      mismatches.first(50).each { |line| puts "  mismatch: #{line}" }
      exit 1 if mismatches.any?
    end

    desc "Verify every Tax workspace's revision digests and hash chain (read-only)"
    task verify: :environment do
      failures = []
      Tax::WorkspaceRecord.find_each do |record|
        result = Tax::WorkspaceStore.new(record.user).verify
        failures << "user #{record.user_id}: #{result.problems.join(", ")}" unless result.ok
      end
      puts "tax:storage:verify workspaces=#{Tax::WorkspaceRecord.count} failures=#{failures.size}"
      failures.first(50).each { |line| puts "  #{line}" }
      exit 1 if failures.any?
    end
  end
end
