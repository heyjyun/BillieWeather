require "test_helper"
require Rails.root.join("test/support/data_lifecycle_seeder").to_s

# Deleting a feedback report erases its files: the attachment, the blob and the bytes in private storage
# (docs/architecture/data-lifecycle.md; the Delete endpoint and account deletion both destroy the report).
class Feedback::ReportErasureTest < ActiveSupport::TestCase
  def stored?(blob) = ActiveRecord::Base.connection.select_value("SELECT 1 FROM private_storage_files WHERE key = #{ActiveRecord::Base.connection.quote(blob.key)}").present?

  test "destroying a report purges its attached files from private storage" do
    user = User.create!(email: "fd10-erasure-#{SecureRandom.hex(4)}@example.com", password: "Gr33nCloud!Rain&2026", nickname: "Synthetic")
    id = DataLifecycleSeeder.new(user).seed!(%w[feedback_reports]).fetch("feedback_reports")
    blob = ActiveStorage::Blob.create_and_upload!(io: StringIO.new("%PDF-1.4 synthetic"), filename: "fd10.pdf", content_type: "application/pdf", service_name: :private_database)
    ActiveStorage::Attachment.create!(name: "attachments", record_type: "Feedback::Report", record_id: id, blob: blob)
    assert stored?(blob)

    Feedback::Report.find(id).destroy!

    refute stored?(blob), "the file's bytes are still in private storage"
    refute ActiveStorage::Blob.exists?(blob.id)
    refute ActiveStorage::Attachment.exists?(blob_id: blob.id)
    assert Feedback::Tombstone.exists?(report_id: id)
  end
end
