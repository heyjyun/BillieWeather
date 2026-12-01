require "active_support/encrypted_file"
require "fileutils"

module Ai
  # A local operator's environment-wide managed settings survive archived Dev builds.
  # Only ciphertext is replaced, under a process-shared lock. No material enters a database dump.
  class LayerVault
    def initialize(root:, key_path:)
      @root = Pathname(root)
      @key = Pathname(key_path)
      @file = @root.join("layers.json.enc")
    end

    def read
      return {} unless @file.exist?
      raise Error, :not_configured unless private_directory?(@root) && private_directory?(@key.dirname) && private_key? && !@file.symlink?
      JSON.parse(encrypted_file.read)
    rescue ActiveSupport::MessageEncryptor::InvalidMessage, JSON::ParserError, SystemCallError,
      ActiveSupport::EncryptedFile::MissingContentError, ActiveSupport::EncryptedFile::InvalidKeyLengthError
      raise Error, :not_configured
    end

    def update
      FileUtils.mkdir_p(@root, mode: 0o700)
      raise Error, :not_configured unless private_directory?(@root)
      File.open(@root.join("write.lock"), File::RDWR | File::CREAT, 0o600) do |lock|
        lock.flock(File::LOCK_EX)
        rows = read
        yield rows
        FileUtils.mkdir_p(@key.dirname, mode: 0o700)
        raise Error, :not_configured unless private_directory?(@key.dirname)
        if @key.exist? || @key.symlink?
          raise Error, :not_configured unless private_key?
        else
          File.open(@key, File::WRONLY | File::CREAT | File::EXCL, 0o600) do |f|
            f.write(ActiveSupport::EncryptedFile.generate_key)
            f.fsync
          end
        end
        encrypted_file.write(JSON.generate(rows))
      end
    rescue SystemCallError
      raise Error, :not_configured
    end

    private

    def private_directory?(path)
      path.directory? && !path.symlink? && path.stat.uid == Process.uid && (path.stat.mode & 0o077).zero?
    end

    def private_key?
      @key.file? && !@key.symlink? && @key.stat.uid == Process.uid && (@key.stat.mode & 0o077).zero?
    end

    def encrypted_file
      # No generic RAILS_MASTER_KEY fallback. This key belongs only to the local BAIE vault.
      ActiveSupport::EncryptedFile.new(content_path: @file, key_path: @key,
        env_key: "", raise_if_missing_key: true)
    end
  end
end
