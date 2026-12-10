require "test_helper"
require "active_storage/service/private_database_service"
require "digest"

# Receipt originals and fixed-asset documents (PrivateFileDelivery, WS11): streamed from private storage in
# CHUNK_BYTES pieces, never stored by the browser (no-store), with a strong ETag (304 without reading the
# file), single byte ranges, and still only for their owner. The guards count SQL statements and requested bytes, never time.
# Synthetic data only.
class PrivateFileDeliveryTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  CHUNK = ActiveStorage::Service::PrivateDatabaseService::CHUNK_BYTES
  SIZE = 3 * 1024 * 1024
  SLICE = /substring\(data FROM (\d+) FOR (\d+)\)/i

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  def jpeg(size, seed: 11) = "\xFF\xD8\xFF\xE0".b + Random.new(seed).bytes(size - 4)

  def receipt_with(data, user: @user, filename: "reçu été.jpg", content_type: "image/jpeg")
    receipt = Finance::Receipt.create!(user: user, source: "upload", filename: filename, content_type: content_type, byte_size: data.bytesize,
      sha256: Digest::SHA256.hexdigest(data))
    receipt.file.attach(io: StringIO.new(data), filename: filename, content_type: content_type, identify: false)
    receipt
  end

  # Statements that touch the file table while the block runs.
  def blob_statements
    sql = []
    callback = ->(*, payload) { sql << payload[:sql] if payload[:sql].include?("private_storage_files") }
    ActiveSupport::Notifications.subscribed(callback, "sql.active_record") { yield }
    sql
  end

  def requested_bytes(sql) = sql.sum { |statement| statement[SLICE, 2].to_i }

  def assert_never_whole_value(sql)
    assert sql.none? { |statement| statement.include?('"data"') }, "no statement selects the whole data column: #{sql.inspect}"
  end

  def assert_not_found
    yield
    assert_response :not_found
  rescue ActiveRecord::RecordNotFound
    pass
  end

  test "a 3 MiB receipt streams in CHUNK_BYTES statements with the same headers as before plus a strong ETag" do
    data = jpeg(SIZE)
    receipt = receipt_with(data)
    sql = blob_statements { get file_finance_receipt_path(receipt) }

    assert_response :ok
    assert_equal Digest::SHA256.hexdigest(data), Digest::SHA256.hexdigest(response.body.b)
    assert_equal "image/jpeg", response.headers["Content-Type"]
    assert_equal ActionDispatch::Http::ContentDisposition.format(disposition: "inline", filename: "reçu été.jpg"), response.headers["Content-Disposition"]
    assert_equal SIZE.to_s, response.headers["Content-Length"]
    assert_equal "bytes", response.headers["Accept-Ranges"]
    assert_match(/\A"[0-9a-f]{64}"\z/, response.headers["ETag"], "a strong validator")
    assert_equal PrivateFileDelivery::CACHE_CONTROL, response.headers["Cache-Control"]
    assert_includes response.headers["Cache-Control"], "private"
    assert_includes response.headers["Cache-Control"], "no-store", "a financial document is never kept by the browser"
    assert_includes response.headers["Content-Security-Policy"], "sandbox"
    assert_equal "nosniff", response.headers["X-Content-Type-Options"]

    assert_never_whole_value(sql)
    reads = sql.grep(SLICE)
    assert_equal (SIZE + CHUNK - 1) / CHUNK, reads.length, sql.inspect
    assert reads.all? { |statement| statement[SLICE, 2].to_i <= CHUNK }
    assert_equal SIZE, requested_bytes(reads)
  end

  test "the body is produced lazily through the whole middleware stack: nothing is read before Rack iterates it" do
    data = jpeg(2 * CHUNK + 10)
    receipt = receipt_with(data)
    # The sign-in from setup (Warden's on_next_request) applies to this first request, made directly on the app.
    env = Rack::MockRequest.env_for("http://www.example.com#{file_finance_receipt_path(receipt)}", "REMOTE_ADDR" => "127.0.0.1")
    body = nil
    before = blob_statements do
      status, _headers, body = Rails.application.call(env)
      assert_equal 200, status
    end
    assert_empty before.grep(SLICE), "no file bytes are read inside the controller or middleware"
    assert_not body.respond_to?(:to_ary), "a buffering middleware (Rack::ETag) would call #to_ary"
    chunks = []
    during = blob_statements { body.each { |chunk| chunks << chunk.b } }
    body.close if body.respond_to?(:close)
    assert_equal data, chunks.join.b
    assert_equal 3, during.grep(SLICE).length
  end

  test "a revisit with the ETag answers 304 without touching the file table; HEAD reads nothing either" do
    receipt = receipt_with(jpeg(SIZE))
    get file_finance_receipt_path(receipt)
    etag = response.headers["ETag"]
    assert etag.present?

    sql = blob_statements { get file_finance_receipt_path(receipt), headers: {"If-None-Match" => etag} }
    assert_response :not_modified
    assert_empty response.body
    assert_equal etag, response.headers["ETag"]
    assert_equal PrivateFileDelivery::CACHE_CONTROL, response.headers["Cache-Control"]
    assert_empty sql, "a 304 never reads the file table"

    get file_finance_receipt_path(receipt), headers: {"If-None-Match" => %(W/"other", W/#{etag})}
    assert_response :not_modified
    get file_finance_receipt_path(receipt), headers: {"If-None-Match" => %("other")}
    assert_response :ok

    sql = blob_statements { head file_finance_receipt_path(receipt) }
    assert_response :ok
    assert_equal SIZE.to_s, response.headers["Content-Length"]
    assert_empty response.body
    assert_empty sql, "HEAD sends headers only"
  end

  test "the ETag follows the file and the disposition" do
    receipt = receipt_with(jpeg(4096))
    get file_finance_receipt_path(receipt)
    inline = response.headers["ETag"]
    get file_finance_receipt_path(receipt, download: 1)
    assert_response :ok
    assert_match(/\Aattachment;/, response.headers["Content-Disposition"])
    assert_not_equal inline, response.headers["ETag"]

    replacement = jpeg(4096, seed: 99)
    receipt.file.attach(io: StringIO.new(replacement), filename: "reçu été.jpg", content_type: "image/jpeg", identify: false)
    get file_finance_receipt_path(receipt), headers: {"If-None-Match" => inline}
    assert_response :ok
    assert_equal replacement, response.body.b
    assert_not_equal inline, response.headers["ETag"]
  end

  test "single byte ranges answer 206 from that slice only; past the end is 416; several ranges get the whole file" do
    data = jpeg(SIZE)
    receipt = receipt_with(data)
    path = file_finance_receipt_path(receipt)
    {
      "bytes=0-99" => 0..99,
      "bytes=#{CHUNK - 500}-#{CHUNK + 499}" => (CHUNK - 500)..(CHUNK + 499),
      "bytes=-500" => (SIZE - 500)..(SIZE - 1),
      "bytes=#{SIZE - 1000}-" => (SIZE - 1000)..(SIZE - 1),
      "bytes=0-" => 0..(SIZE - 1)
    }.each do |header, range|
      sql = blob_statements { get path, headers: {"Range" => header} }
      assert_response :partial_content
      assert_equal data.byteslice(range), response.body.b, header
      assert_equal "bytes #{range.begin}-#{range.end}/#{SIZE}", response.headers["Content-Range"], header
      assert_equal range.size.to_s, response.headers["Content-Length"], header
      assert_equal "bytes", response.headers["Accept-Ranges"]
      assert_never_whole_value(sql)
      assert_equal range.size, requested_bytes(sql), header
      assert sql.grep(SLICE).all? { |statement| statement[SLICE, 2].to_i <= CHUNK }, header
    end

    sql = blob_statements { get path, headers: {"Range" => "bytes=2048-3071"} }
    assert_response :partial_content
    assert_equal data.byteslice(2048, 1024), response.body.b
    assert_equal 1, sql.length, "a 1 KiB range is one statement: #{sql.inspect}"
    assert_equal 1024, requested_bytes(sql)

    sql = blob_statements { get path, headers: {"Range" => "bytes=#{SIZE + 10}-"} }
    assert_response :range_not_satisfiable
    assert_equal "bytes */#{SIZE}", response.headers["Content-Range"]
    assert_empty response.body
    assert_empty sql

    get path, headers: {"Range" => "bytes=0-1,5-6"}
    assert_response :ok
    assert_equal SIZE, response.body.bytesize

    get path, headers: {"Range" => "bytes=0-9", "If-Range" => %("an older file")}
    assert_response :ok
    assert_equal SIZE, response.body.bytesize
    get path, headers: {"Range" => "bytes=0-9", "If-Range" => response.headers["ETag"]}
    assert_response :partial_content
    assert_equal data.byteslice(0, 10), response.body.b
  end

  test "another person's receipt is still a 404, even with the right ETag" do
    other = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: other.id) { |profile| profile.currency = "USD" }
    theirs = receipt_with(jpeg(4096, seed: 5), user: other)
    etag_for = Class.new { include PrivateFileDelivery }.new
    mine = receipt_with(jpeg(4096, seed: 6))
    get file_finance_receipt_path(mine)
    assert_equal etag_for.send(:private_blob_etag, mine.file.blob, "inline"), response.headers["ETag"], "the ETag below is the one the owner would get"
    etag = etag_for.send(:private_blob_etag, theirs.file.blob, "inline")

    assert_not_found { get file_finance_receipt_path(theirs) }
    assert_not_found { get file_finance_receipt_path(theirs), headers: {"If-None-Match" => etag} }
    assert_not_found { get file_finance_receipt_path(theirs), headers: {"Range" => "bytes=0-10"} }
  end

  def asset_with_document(data)
    post finance_fixed_assets_path, params: {fixed_asset: {name: "Synthetic condo", category: "real_estate", usage: "income_producing", currency: "USD",
                                                           purchase_price: "420,000", acquisition_costs: "", acquired_on: "2019-05-01", ownership_percent: "100"}, initial: {current_value: "500000", valued_on: (@user.finance_today - 1).iso8601, source: "appraisal"}}
    asset = Finance::FixedAsset.where(user_id: @user.id).order(:id).last
    asset.documents.attach(io: StringIO.new(data), filename: "deed.pdf", content_type: "application/pdf", identify: false)
    [asset, asset.documents.first]
  end

  test "a fixed-asset document streams in CHUNK_BYTES statements" do
    data = "%PDF-1.4\n".b + Random.new(3).bytes(SIZE - 9)
    asset, document = asset_with_document(data)
    sql = blob_statements { get document_finance_fixed_asset_path(asset, document) }
    assert_response :ok
    assert_equal data, response.body.b
    assert_equal "application/pdf", response.headers["Content-Type"]
    assert_equal ActionDispatch::Http::ContentDisposition.format(disposition: "inline", filename: "deed.pdf"), response.headers["Content-Disposition"]
    assert_equal PrivateFileDelivery::CACHE_CONTROL, response.headers["Cache-Control"]
    assert_includes response.headers["Content-Security-Policy"], "sandbox"
    assert_never_whole_value(sql)
    assert_equal (SIZE + CHUNK - 1) / CHUNK, sql.grep(SLICE).length
  end

  test "a fixed-asset document revisit with the ETag answers 304 without touching the file table" do
    asset, document = asset_with_document("%PDF-1.4\n%synthetic\n".b)
    get document_finance_fixed_asset_path(asset, document)
    etag = response.headers["ETag"]
    sql = blob_statements { get document_finance_fixed_asset_path(asset, document), headers: {"If-None-Match" => etag} }
    assert_response :not_modified
    assert_empty response.body
    assert_empty sql
  end
end
