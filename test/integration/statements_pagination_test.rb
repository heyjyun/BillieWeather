require "test_helper"
require_relative "../performance/support/probe"

# Statement history is paged on the server: a page of rows is loaded, the count is SQL, and every link to a
# specific statement lands on the page that holds it. Order: newest import first, id breaking ties.
class StatementsPaginationTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers

  setup do
    @user = create(:onboarded_user)
    Finance::Profile.find_or_create_by!(user: @user) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  # Oldest first, so the last one created is row 1 of the list.
  def make(count, user: @user, prefix: "p")
    base = Time.zone.parse("2026-01-01 00:00")
    count.times.map do |i|
      Finance::Statement.create!(user: user, filename: "#{prefix}-#{format("%03d", i)}.csv", currency: "USD",
        sha256: Digest::SHA256.hexdigest("#{prefix}-#{user.id}-#{i}"), transaction_count: 1, created_at: base + i.minutes)
    end
  end

  def rows = css_select("tbody tr[id^='statement-']")

  def row_names = rows.map { |row| row.at_css("strong").text }

  test "defaults to 25 newest first, with a count and accessible navigation" do
    list = make(60)
    get finance_statements_path
    assert_response :success
    assert_equal 25, rows.size
    assert_equal list.last.filename, row_names.first
    assert_equal list[-25].filename, row_names.last
    assert_select "span.bw-count", "60"
    assert_select "nav[aria-label='Statement history pages'] span[aria-current='page']", "1"
    assert_select "nav a[rel=next][href*='page=2']"
    assert_select "nav a[rel=prev]", 0
    assert_select "#statement-pagination-summary", /1–25 of 60/
  end

  test "50 and 100 per page are allowed and anything else is 25" do
    make(120)
    get finance_statements_path(per_page: 50)
    assert_equal 50, rows.size
    get finance_statements_path(per_page: 100)
    assert_equal 100, rows.size
    ["10", "26", "0", "-5", "abc", "1000000", "50; drop"].each do |bad|
      get finance_statements_path(per_page: bad)
      assert_response :success
      assert_equal 25, rows.size, "per_page=#{bad}"
    end
  end

  test "pages do not overlap, out-of-range pages are clamped" do
    list = make(55)
    seen = (1..3).flat_map do |page|
      get finance_statements_path(page: page)
      row_names
    end
    assert_equal 55, seen.size
    assert_equal list.map(&:filename).sort, seen.sort
    get finance_statements_path(page: 3)
    assert_equal 5, rows.size
    assert_select "nav a[rel=next]", 0
    [99, 0, -4, "x"].each do |bad|
      get finance_statements_path(page: bad)
      assert_response :success
      assert_equal((bad == 99) ? 5 : 25, rows.size, "page=#{bad}")
    end
  end

  test "page links keep per_page and account_review, and a short list shows no pager" do
    make(120)
    get finance_statements_path(per_page: 50, account_review: 1, page: 2)
    assert_select "nav a[rel=prev][href*='per_page=50'][href*='account_review=1']"
    assert_select "nav a[rel=next][href*='per_page=50'][href*='account_review=1'][href*='page=3']"
    assert_select "input[name=account_review][value='1']"
    assert_select "p.bw-pagination-sizes a[href*='/app/statements?'][href*='account_review=1']"
    assert_select "a[href*='/app/statements.']", 0
    @user.finance_statements.where.not(id: @user.finance_statements.order(:created_at).limit(5).select(:id)).destroy_all
    get finance_statements_path
    assert_equal 5, rows.size
    assert_select "nav.bw-pagination", 0
  end

  test "statement=<id> opens the page that holds the statement, with its anchor" do
    list = make(70)
    target = list[-40] # 40th newest: page 2 of 25, page 1 of 50
    get finance_statements_path(statement: target.id, anchor: "statement-#{target.id}")
    assert_select "tr#statement-#{target.id}"
    assert_select "nav span[aria-current='page']", "2"
    get finance_statements_path(statement: target.id, per_page: 50)
    assert_select "tr#statement-#{target.id}"
    assert_select "nav span[aria-current='page']", "1"
    get finance_statements_path(statement: list.first.id)
    assert_select "nav span[aria-current='page']", "3"
    assert_select "tr#statement-#{list.first.id}"
    # the no-JavaScript assign link resolves the same way and opens the row's forms
    get finance_statements_path(assign: target.id)
    assert_select "tr#statement-#{target.id} details[open] form"
    # garbage ids fall back to the page param
    ["abc", "0", "999999999", "1; select"].each do |bad|
      get finance_statements_path(statement: bad, page: 2)
      assert_response :success
      assert_select "nav span[aria-current='page']", "2"
    end
  end

  test "another user's statements never appear and their ids do not resolve a page" do
    make(30)
    other = create(:onboarded_user)
    foreign = make(40, user: other, prefix: "x")
    get finance_statements_path(per_page: 100)
    assert_equal 30, rows.size
    assert_select "span.bw-count", "30"
    assert_no_match(/x-0\d\d\.csv/, response.body)
    get finance_statements_path(statement: foreign.first.id, page: 2)
    assert_select "nav span[aria-current='page']", "2"
    assert_select "tr#statement-#{foreign.first.id}", 0
    assert_equal 5, rows.size
    get finance_statements_path(assign: foreign.first.id)
    assert_select "details.bw-account-assignment[open]", 0
    patch finance_statement_path(foreign.first), params: {bank_account_id: 1}
    assert_response :not_found
  end

  test "assigning an account returns to the page with the row" do
    list = make(60)
    account = Finance::BankAccount.create!(user: @user, identity_key: "a" * 64, bank_name: "B", name: "N", last4: "1234", kind: "cash")
    target = list.first
    patch finance_statement_path(target), params: {bank_account_id: account.id}
    assert_redirected_to finance_statements_path(statement: target.id, anchor: "statement-#{target.id}")
    follow_redirect!
    assert_select "tr#statement-#{target.id}"
  end

  test "per_page survives the assign flow in forms, the no-JavaScript form and the redirect" do
    list = make(120)
    account = Finance::BankAccount.create!(user: @user, identity_key: "b" * 64, bank_name: "B", name: "N", last4: "1234", kind: "cash")
    get finance_statements_path(per_page: 50)
    assert_equal 2, Nokogiri::HTML5.fragment(response.body[%r{<template id="bw-account-assignment-template">(.*?)</template>}m, 1]).css("input[name=per_page][value='50']").size
    get finance_statements_path(assign: list[-60].id, per_page: 100)
    assert_select "tr#statement-#{list[-60].id} form input[name=per_page][value='100']", 2
    get finance_statements_path
    assert_select "input[name=per_page]", 0
    patch finance_statement_path(list[-60]), params: {bank_account_id: account.id, per_page: "50"}
    assert_redirected_to finance_statements_path(statement: list[-60].id, per_page: 50, anchor: "statement-#{list[-60].id}")
    patch finance_statement_path(list[-60]), params: {bank_account_id: account.id, per_page: "7"}
    assert_redirected_to finance_statements_path(statement: list[-60].id, anchor: "statement-#{list[-60].id}")
  end

  test "a statement imported right now is on the first page" do
    make(60)
    csv = Rack::Test::UploadedFile.new(StringIO.new("Date,Description,Amount\n2026-02-01,Fresh coffee,-3.00\n"), "text/csv", original_filename: "fresh-import.csv")
    post finance_statements_path, params: {files: [csv]}
    assert_response :success
    assert_equal "fresh-import.csv", row_names.first
    assert_select "span.bw-count", "61"
  end

  test "an out-of-range page also works on the error re-render" do
    make(30)
    patch finance_statement_path(@user.finance_statements.first), params: {bank_account: {bank_name: "", name: "", last4: "1", kind: "cash"}, page: 9}
    assert_response :unprocessable_entity
    assert_equal 5, rows.size, "page 9 is clamped to the last page"
  end

  test "queries and html do not grow with the number of statements" do
    make(30)
    get finance_statements_path # warm
    sample = ->(&block) { ActiveRecord::Base.connection.clear_query_cache; BilliePerf::Probe.measure { block.call; [response.status, response.body.bytesize] } }
    small = sample.call { get finance_statements_path }
    small_bytes = response.body.bytesize
    make(400, prefix: "q")
    big = sample.call { get finance_statements_path }
    big_bytes = response.body.bytesize
    assert_equal 25, rows.size
    assert_equal small.queries, big.queries, "page queries must not depend on the number of statements"
    assert_operator (big_bytes - small_bytes).abs, :<, 4000
    assert_operator big_bytes, :<, small_bytes + 4000
    get finance_statements_path(per_page: 100)
    assert_equal 100, rows.size
    assert_operator response.body.bytesize, :<, 300_000
    oldest = @user.finance_statements.order(:created_at).first.id
    deep = sample.call { get finance_statements_path(statement: oldest) }
    assert_operator deep.queries, :<=, big.queries + 2
  end
end
