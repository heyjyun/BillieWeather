require "test_helper"
require "active_storage/service/private_database_service"

# ActiveStorage::Service::PrivateDatabaseService reads files in bounded pieces (WS11): streaming #download
# and #download_chunk use substring statements of at most CHUNK_BYTES and never select the whole value.
# Synthetic bytes only.
class PrivateDatabaseServiceTest < ActiveSupport::TestCase
  CHUNK = ActiveStorage::Service::PrivateDatabaseService::CHUNK_BYTES

  setup do
    @service = ActiveStorage::Blob.services.fetch(:private_database)
  end

  def store(data)
    key = SecureRandom.base58(28)
    @service.upload(key, StringIO.new(data))
    key
  end

  def bytes(size) = Random.new(size).bytes(size).b

  def statements
    sql = []
    callback = ->(*, payload) { sql << payload[:sql] if payload[:sql].include?("private_storage_files") }
    ActiveSupport::Notifications.subscribed(callback, "sql.active_record") { yield }
    sql
  end

  test "streaming download yields pieces of at most CHUNK_BYTES that add up to the file, one statement each" do
    [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK + 7].each do |size|
      data = bytes(size)
      key = store(data)
      chunks = []
      sql = statements { @service.download(key) { |chunk| chunks << chunk } }
      assert_equal Digest::SHA256.hexdigest(data), Digest::SHA256.hexdigest(chunks.join.b), "size #{size}"
      assert chunks.all? { |chunk| chunk.bytesize.between?(1, CHUNK) && chunk.encoding == Encoding::BINARY }, "size #{size}"
      assert_equal (size + CHUNK - 1) / CHUNK, chunks.length, "size #{size}"
      reads = sql.grep(/substring\(data FROM \d+ FOR (\d+)\)/i)
      assert_equal chunks.length, reads.length, "size #{size}"
      assert_equal 1, (sql - reads).length, "one size lookup, size #{size}"
      assert sql.none? { |statement| statement.include?('"data"') }, "never the whole value, size #{size}: #{sql.inspect}"
      assert_equal data, @service.download(key), "the blockless download is unchanged, size #{size}"
      assert_equal Encoding::BINARY, @service.download(key).encoding
    end
  end

  test "download_chunk returns exactly String#byteslice of the file" do
    data = bytes(3 * CHUNK + 7)
    key = store(data)
    size = data.bytesize
    ranges = [0..0, 0...0, 0..9, 5...5, 10..20, 3..1, (CHUNK - 2)..(CHUNK + 2), (size - 3)..(size + 100), size..(size + 5), (size + 1)..(size + 5),
      0...size, 0.., 7.., ..5, ...5, -10..-1, -10.., -5..2, (-size - 1)..3, 0..-1, 2...-2]
    ranges.each do |range|
      expected = data.byteslice(range)
      actual = @service.download_chunk(key, range)
      if expected.nil?
        assert_nil actual, range.inspect
      else
        assert_equal expected, actual, range.inspect
        assert_equal Encoding::BINARY, actual.encoding, range.inspect
      end
    end
    small = store("x")
    [0..0, 0..5, 1..2, 2..3, -1.., -2..].each do |range|
      expected = "x".byteslice(range)
      expected.nil? ? assert_nil(@service.download_chunk(small, range), range.inspect) : assert_equal(expected, @service.download_chunk(small, range), range.inspect)
    end
  end

  test "a small chunk asks the database for that slice only, in one statement" do
    key = store(bytes(3 * CHUNK))
    sql = statements { assert_equal 1024, @service.download_chunk(key, 2048...3072).bytesize }
    assert_equal 1, sql.length, sql.inspect
    assert_match(/substring\(data FROM 2049 FOR 1024\)/i, sql.first)
  end

  test "a missing file raises FileNotFoundError, before anything is yielded" do
    yielded = false
    assert_raises(ActiveStorage::FileNotFoundError) { @service.download("missing-#{SecureRandom.hex(4)}") { yielded = true } }
    assert_not yielded
    assert_raises(ActiveStorage::FileNotFoundError) { @service.download("missing-#{SecureRandom.hex(4)}") }
    assert_raises(ActiveStorage::FileNotFoundError) { @service.download_chunk("missing-#{SecureRandom.hex(4)}", 0..10) }
    assert_raises(ActiveStorage::FileNotFoundError) { @service.download_chunk("missing-#{SecureRandom.hex(4)}", -5..) }
  end
end
