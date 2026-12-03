class OfficialAccountSyncRun < ActiveRecord::Base
  # Like BillieCommand::CommandExecution/CommandRequest and Finance::LearningRun, this inherits
  # ActiveRecord::Base directly rather than ApplicationRecord: the primary key is itself a UUID
  # (not an incrementing integer), and ApplicationRecord's ObfuscatesId#find/#to_param treat any id
  # string whose String#to_i is 0 (any UUID starting with "0" or a letter) as a Hashids-obfuscated
  # id and fail to decode it, which would make most run ids unfindable.
  self.table_name = "official_account_sync_runs"
  self.filter_attributes += [:sealed_data]

  def contents
    box.decrypt_and_verify(sealed_data, purpose: id)
  end

  def contents=(value)
    self.sealed_data = box.encrypt_and_sign(value, purpose: id)
  end

  private

  def box
    key = Rails.application.key_generator.generate_key("official-account-sync/destination-backup/v1", 32)
    ActiveSupport::MessageEncryptor.new(key, cipher: "aes-256-gcm", serializer: JSON)
  end
end
