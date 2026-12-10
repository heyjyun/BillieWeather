require "test_helper"
require "active_storage/service/private_database_service"
require "digest"

# VL2-E adversarial checks for 5a135c29 (PrivateFileDelivery). Copy into test/integration/ of an export.
class PrivateFileDeliveryVl2eTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  def receipt_with(data, user: @user)
    receipt = Finance::Receipt.create!(user: user, source: "upload", filename: "r.jpg", content_type: "image/jpeg", byte_size: data.bytesize,
      sha256: Digest::SHA256.hexdigest(data))
    receipt.file.attach(io: StringIO.new(data), filename: "r.jpg", content_type: "image/jpeg", identify: false)
    receipt
  end

  def asset_with_document(data)
    post finance_fixed_assets_path, params: {fixed_asset: {name: "Synthetic condo", category: "real_estate", usage: "income_producing", currency: "USD",
                                                           purchase_price: "420,000", acquisition_costs: "", acquired_on: "2019-05-01", ownership_percent: "100"}, initial: {current_value: "500000", valued_on: (@user.finance_today - 1).iso8601, source: "appraisal"}}
    asset = Finance::FixedAsset.where(user_id: @user.id).order(:id).last
    asset.documents.attach(io: StringIO.new(data), filename: "deed.pdf", content_type: "application/pdf", identify: false)
    [asset, asset.documents.first]
  end

  def assert_not_found
    yield
    assert_response :not_found
  rescue ActiveRecord::RecordNotFound
    pass
  end

  test "range edge cases on a small file" do
    data = "\xFF\xD8\xFF\xE0".b + "0123456789".b
    r = receipt_with(data)
    size = data.bytesize
    {"bytes=0-0" => [206, data[0, 1]], "bytes=-1" => [206, data[-1, 1]], "bytes=#{size - 1}-" => [206, data[-1, 1]],
     "bytes=0-99999999999" => [206, data], "bytes=-99999999999" => [206, data], "bytes=3-2" => [200, data],
     "bytes=#{size}-" => [416, ""], "bytes=99999999999-" => [416, ""], "bytes=-0" => [416, ""],
     "bytes=0-1,4-5" => [200, data], "items=0-1" => [200, data], "bytes=abc" => [200, data]}.each do |range, (status, body)|
      get file_finance_receipt_path(r), headers: {"Range" => range}
      assert_equal status, response.status, range
      assert_equal body, response.body.b, range
      assert_equal "private, no-store", response.headers["Cache-Control"], range
      assert_equal "bytes */#{size}", response.headers["Content-Range"], range if status == 416
      assert_equal body.bytesize.to_s, response.headers["Content-Length"], range unless status == 416
    end
  end

  test "If-Range with a stale validator sends the whole file; matching If-None-Match beats Range" do
    data = "\xFF\xD8\xFF\xE0abcdef".b
    r = receipt_with(data)
    get file_finance_receipt_path(r)
    etag = response.headers["ETag"]
    get file_finance_receipt_path(r), headers: {"Range" => "bytes=0-1", "If-Range" => "\"stale\""}
    assert_equal 200, response.status
    assert_equal data, response.body.b
    get file_finance_receipt_path(r), headers: {"Range" => "bytes=0-1", "If-Range" => etag}
    assert_equal 206, response.status
    get file_finance_receipt_path(r), headers: {"Range" => "bytes=0-1", "If-None-Match" => "W/#{etag}"}
    assert_equal 304, response.status
  end

  test "an empty file: whole is 200 empty, any range is 416" do
    r = receipt_with("".b)
    get file_finance_receipt_path(r)
    assert_equal 200, response.status
    assert_equal "", response.body
    get file_finance_receipt_path(r), headers: {"Range" => "bytes=0-0"}
    assert_equal 416, response.status
  end

  test "cross-tenant: another person's receipt with their ETag / '*' / Range is 404 and sends no ETag" do
    other = create(:onboarded_user, usage_region: "US")
    theirs = receipt_with("\xFF\xD8\xFF\xE0secret".b, user: other)
    ["*", "\"x\""].each do |inm|
      assert_not_found { get file_finance_receipt_path(theirs), headers: {"If-None-Match" => inm, "Range" => "bytes=0-1"} }
      assert_nil response.headers["ETag"]
      refute_includes response.body.to_s, "secret"
    end
  end

  test "cross-tenant fixed-asset document: my asset id with someone else's attachment id is 404" do
    _mine, _doc = asset_with_document("%PDF-1.4\nmine\n".b)
    mine = Finance::FixedAsset.where(user_id: @user.id).order(:id).last
    other = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: other.id) { |profile| profile.currency = "USD" }
    sign_out @user
    sign_in other
    _theirs, their_doc = asset_with_document("%PDF-1.4\nsecret\n".b)
    sign_out other
    sign_in @user
    assert_not_found { get document_finance_fixed_asset_path(mine, their_doc), headers: {"Range" => "bytes=0-3"} }
    refute_includes response.body.to_s, "secret"
  end

  test "HEAD with a range reads nothing and reports the slice length" do
    data = "\xFF\xD8\xFF\xE0abcdef".b
    r = receipt_with(data)
    head file_finance_receipt_path(r), headers: {"Range" => "bytes=2-5"}
    assert_equal 206, response.status
    assert_equal "4", response.headers["Content-Length"]
    assert_equal "", response.body
  end
end
