require "active_storage/service"

module ActiveStorage
  # An Active Storage service that keeps file bytes in Postgres (private_storage_files).
  #
  # Used for small, sensitive files such as payment QR codes:
  # * persistent: the hosting plan's disk is wiped on every deploy, the database is not;
  # * private: it never produces a URL. Files are only readable through an app
  #   controller that checks authorization and calls #download. Active Storage's own
  #   blob/representation routes refuse blobs on this service
  #   (config/initializers/private_active_storage.rb).
  #
  # Reading: the whole value is selected only by the non-streaming #download. Streaming (#download with a
  # block) and #download_chunk read with `substring(data FROM .. FOR ..)`, at most CHUNK_BYTES per statement,
  # so serving a 10 MB receipt never holds the whole file (hex-encoded on the wire) in Ruby memory. Chunk
  # reads bypass the query cache, which would otherwise keep every chunk alive until the request ends.
  class Service::PrivateDatabaseService < Service
    CHUNK_BYTES = 512 * 1024
    MAX_SQL_INT = 2**31 - 1 # substring's FROM and FOR are integers

    def initialize(public: false, **)
      raise ArgumentError, "PrivateDatabaseService cannot be public" if public
      @public = false
    end

    def upload(key, io, checksum: nil, **)
      instrument :upload, key: key, checksum: checksum do
        io.rewind if io.respond_to?(:rewind)
        data = io.read.to_s.b
        if checksum && ActiveStorage.checksum_implementation.base64digest(data) != checksum
          raise ActiveStorage::IntegrityError
        end
        PrivateStorageFile.upsert({key: key, data: data, byte_size: data.bytesize}, unique_by: :key)
      end
    end

    # With a block: yields the file in pieces of at most CHUNK_BYTES, one statement each; the length comes
    # from the byte_size column. A missing key raises ActiveStorage::FileNotFoundError before anything is yielded.
    def download(key, &block)
      if block
        instrument(:streaming_download, key: key) { stream(key, &block) }
      else
        instrument(:download, key: key) { data_for(key) }
      end
    end

    # The same bytes as the whole file's #byteslice(range) (nil when the range starts past the end), read
    # with one substring statement (two when the range counts from the end and needs the size first).
    def download_chunk(key, range)
      instrument(:download_chunk, key: key, range: range) do
        first, last = range.begin, range.end
        if (first.nil? || first.between?(0, MAX_SQL_INT - 1)) && last && last >= 0
          first ||= 0
          length = [(range.exclude_end? ? last : last + 1) - first, 0].max
          bytes, size = slice_with_size(key, first, length)
          (first > size) ? nil : bytes
        else
          size = byte_size_for(key)
          first, length = slice_bounds(range, size)
          if first.nil? then nil
          elsif length.zero? then "".b
          else
            slice(key, first, length)
          end
        end
      end
    end

    def delete(key)
      instrument(:delete, key: key) { PrivateStorageFile.where(key: key).delete_all }
    end

    def delete_prefixed(prefix)
      instrument(:delete_prefixed, prefix: prefix) do
        PrivateStorageFile.where("key LIKE ?", "#{PrivateStorageFile.sanitize_sql_like(prefix)}%").delete_all
      end
    end

    def exist?(key)
      instrument(:exist, key: key) do |payload|
        payload[:exist] = PrivateStorageFile.exists?(key: key)
      end
    end

    def url_for_direct_upload(*, **)
      raise NotImplementedError, "PrivateDatabaseService does not support direct uploads"
    end

    def compose(*, **)
      raise NotImplementedError, "PrivateDatabaseService does not support compose"
    end

    private

    # There is no URL for these files, by design.
    def private_url(*, **)
      raise ActiveStorage::Error, "PrivateDatabaseService files have no URL; serve them through an authorizing controller"
    end

    def data_for(key)
      PrivateStorageFile.where(key: key).pick(:data)&.b || raise(ActiveStorage::FileNotFoundError)
    end

    def stream(key)
      size = byte_size_for(key)
      offset = 0
      while offset < size
        chunk = slice(key, offset, [CHUNK_BYTES, size - offset].min)
        break if chunk.empty? # byte_size disagrees with the stored bytes; never loop forever
        yield chunk
        offset += chunk.bytesize
      end
    end

    def byte_size_for(key)
      PrivateStorageFile.uncached { PrivateStorageFile.where(key: key).pick(:byte_size) } || raise(ActiveStorage::FileNotFoundError)
    end

    # `length` bytes from the 0-based `offset` (fewer at the end of the file).
    def slice(key, offset, length)
      slice_with_size(key, offset, length).first
    end

    def slice_with_size(key, offset, length)
      expression = PrivateStorageFile.sanitize_sql_array(["substring(data FROM ? FOR ?)", Integer(offset) + 1, Integer(length).clamp(0, MAX_SQL_INT)])
      row = PrivateStorageFile.uncached { PrivateStorageFile.where(key: key).pick(Arel.sql(expression), :byte_size) }
      raise ActiveStorage::FileNotFoundError unless row
      [row.first.to_s.b, row.last]
    end

    # String#byteslice's range rules for a string of `size` bytes: [0-based first, length], or nil when the
    # range starts outside the string.
    def slice_bounds(range, size)
      first = range.begin || 0
      first += size if first.negative?
      return nil if first.negative? || first > size
      last = range.end
      stop = if last.nil?
        size
      else
        last += size if last.negative?
        range.exclude_end? ? last : last + 1
      end
      [first, (stop.clamp(..size) - first).clamp(0..)]
    end
  end
end
