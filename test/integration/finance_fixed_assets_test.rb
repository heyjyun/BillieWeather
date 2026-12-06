require "test_helper"
require_relative "../support/billie_method_stub"

# Fixed Assets on the website: managing assets and their records, tenant isolation, AI drafts that are only
# saved after the person confirms them, documents, cross-module integration and every interface language.
# Synthetic data only; AI is mocked (labelled MOCKED) and never called without consent.
class FinanceFixedAssetsTest < ActionDispatch::IntegrationTest
  include Devise::Test::IntegrationHelpers
  include BillieMethodStub

  DraftResponse = Struct.new(:payload) { def json = payload }
  DraftResult = Struct.new(:response)
  TextResult = Struct.new(:text, :provider_name)

  setup do
    @user = create(:onboarded_user, usage_region: "US")
    Finance::Profile.find_or_create_by!(user_id: @user.id) { |profile| profile.currency = "USD" }
    sign_in @user
  end

  def create_asset(**attributes)
    post finance_fixed_assets_path, params: {fixed_asset: {name: "Synthetic condo", category: "real_estate", usage: "income_producing", currency: "USD",
                                                           purchase_price: "420,000", acquisition_costs: "", acquired_on: "2019-05-01", ownership_percent: "100"}.merge(attributes), initial: {current_value: "500000", valued_on: (@user.finance_today - 1).iso8601, source: "appraisal"}}
    Finance::FixedAsset.where(user_id: @user.id).order(:id).last
  end

  def loan_account(user = @user, owed: 300_000)
    user.finance_bank_accounts.create!(manual: true, name: "Synthetic mortgage", account_type: "loan", account_subtype: "mortgage", currency: "USD", opening_balance: -owed, opening_balance_on: user.finance_today - 10)
  end

  def checking(user = @user)
    user.finance_bank_accounts.find_by(name: "Synthetic checking") ||
      user.finance_bank_accounts.create!(manual: true, name: "Synthetic checking", account_type: "checking", currency: "USD", opening_balance: 1000, opening_balance_on: Date.new(2020, 1, 1))
  end

  def entry(user = @user, amount: 2_400, description: "SYNTHETIC RENT")
    user.finance_transactions.create!(bank_account: checking(user), booked_on: user.finance_today - 3, description: description, original_description: description,
      amount: amount, kind: amount.negative? ? "expense" : "income", entry_origin: "manual")
  end

  def upload(name, type, body)
    file = Tempfile.new(["fixture", File.extname(name)])
    file.binmode
    file.write(body)
    file.rewind
    Rack::Test::UploadedFile.new(file.path, type, original_filename: name)
  end

  test "create from the form: thousands separators parse, blanks stay unknown, the initial valuation is saved" do
    asset = create_asset
    assert_redirected_to finance_fixed_asset_path(asset)
    assert_equal 420_000, asset.purchase_price
    assert_nil asset.acquisition_costs, "blank is unknown, never 0"
    assert_equal [[500_000, "appraisal"]], asset.valuations.map { |v| [v.amount, v.source] }
    follow_redirect!
    assert_select "h1", "Synthetic condo"
    assert_select "[data-metric=current_value]", /\$500,000/
    assert_select "[data-metric=unrealized_change]", 0, "gain/loss is hidden until the person chooses to see it"
    patch finance_fixed_assets_display_path, params: {columns: %w[current_value outstanding_debt net_equity unrealized_gain_loss]}
    get finance_fixed_asset_path(asset)
    assert_select "[data-metric=unrealized_change]", /\+\$80,000/
    assert_select "[data-metric=noi]", /Unknown/
    assert_select "#asset-missing", /expected income or costs/
    assert_select "[data-metric=cap_rate]"
  end

  test "personal-use assets do not show income metrics" do
    asset = create_asset(usage: "personal", name: "Synthetic family car", category: "vehicle")
    get finance_fixed_asset_path(asset)
    assert_select "[data-metric=noi], [data-metric=cap_rate], [data-metric=cash_on_cash], [data-metric=irr]", count: 0
    assert_select "[data-metric=equity]"
  end

  test "invalid input is refused with messages and nothing is saved" do
    assert_no_difference -> { Finance::FixedAsset.count } do
      post finance_fixed_assets_path, params: {fixed_asset: {name: "", category: "spaceship", currency: "USD", purchase_price: "12abc", ownership_percent: "150"}, initial: {current_value: "-5"}}
    end
    assert_response :unprocessable_entity
    assert_select "#asset-form-errors"
  end

  test "edit, search, filter, sort, archive, dispose, reinstate and delete" do
    condo = create_asset
    car = create_asset(name: "Synthetic hatchback", category: "vehicle", usage: "personal", purchase_price: "20000")
    patch finance_fixed_asset_path(car), params: {fixed_asset: {location: "Garage 2", currency: "EUR"}}
    assert_equal "Garage 2", car.reload.location
    assert_equal "USD", car.currency, "currency is fixed after creation"
    get finance_fixed_assets_path(q: "hatch")
    assert_select "#asset-#{car.id}"
    assert_select "#asset-#{condo.id}", 0
    get finance_fixed_assets_path(category: "real_estate", sort: "value")
    assert_select "#asset-#{condo.id}"
    assert_select "#asset-#{car.id}", 0
    patch archive_finance_fixed_asset_path(car)
    get finance_fixed_assets_path
    assert_select "#asset-#{car.id}", 0
    get finance_fixed_assets_path(status: "archived")
    assert_select "#asset-#{car.id}"
    patch unarchive_finance_fixed_asset_path(car)
    patch dispose_finance_fixed_asset_path(condo), params: {disposed_on: (@user.finance_today - 1).iso8601, disposal_price: "560,000", disposal_costs: "20000"}
    assert_equal 560_000, condo.reload.disposal_price
    get finance_fixed_asset_path(condo)
    assert_select "[data-metric=realized_gain]", /\+\$120,000/   # 560,000 − 20,000 − 420,000
    patch reinstate_finance_fixed_asset_path(condo)
    assert_nil condo.reload.disposed_on
    assert_difference -> { Finance::FixedAsset.count }, -1 do
      delete finance_fixed_asset_path(car)
    end
    assert Finance::AuditEvent.where(user_id: @user.id, subject_type: "FixedAsset", action: "delete").exists?
  end

  test "loans are read from loan accounts; unlinking or deleting the asset keeps the account and transactions" do
    asset = create_asset
    account = loan_account
    post finance_fixed_asset_liabilities_path(asset), params: {bank_account_id: account.id, original_principal: "336,000"}
    get finance_fixed_asset_path(asset)
    assert_select "[data-metric=liabilities]", /\$300,000/
    assert_select "[data-metric=equity]", /\$200,000/
    assert_select "#loan-#{account.id}", /\$300,000/
    rent = entry
    post finance_fixed_asset_transaction_links_path(asset), params: {transaction_id: rent.id}
    assert_equal "income", asset.transaction_links.sole.role, "money in is income by default"
    delete finance_fixed_asset_path(asset)
    assert Finance::BankAccount.exists?(account.id)
    assert Finance::Transaction.exists?(rent.id)
  end

  test "tenant isolation: another person's asset, loan account or transaction can never be read, changed or linked" do
    mine = create_asset
    other = create(:onboarded_user, usage_region: "US")
    theirs = Finance::FixedAsset.create!(user: other, name: "Other person's asset", category: "other", currency: "USD")
    their_loan = loan_account(other)
    their_entry = entry(other)
    get finance_fixed_asset_path(theirs)
    assert_response :not_found
    patch finance_fixed_asset_path(theirs), params: {fixed_asset: {name: "Hijacked"}}
    assert_response :not_found
    delete finance_fixed_asset_path(theirs)
    assert_response :not_found
    post finance_fixed_asset_valuations_path(theirs), params: {amount: "1"}
    assert_response :not_found
    get document_finance_fixed_asset_path(theirs, 1)
    assert_response :not_found
    post finance_fixed_asset_liabilities_path(mine), params: {bank_account_id: their_loan.id}
    post finance_fixed_asset_transaction_links_path(mine), params: {transaction_id: their_entry.id}
    assert_empty mine.liability_links.reload
    assert_empty mine.transaction_links.reload
    assert_equal "Other person's asset", theirs.reload.name
    get finance_fixed_assets_path
    assert_no_match "Other person's asset", response.body
  end

  test "the database refuses cross-owner references even without the app's checks" do
    other = create(:onboarded_user, usage_region: "US")
    mine = Finance::FixedAsset.create!(user: @user, name: "Mine", category: "other", currency: "USD")
    assert_raises(ActiveRecord::InvalidForeignKey) do
      Finance::FixedAssetLiability.new(user: @user, fixed_asset: mine, bank_account_id: loan_account(other).id).save!(validate: false)
    end
    assert_raises(ActiveRecord::InvalidForeignKey) do
      Finance::FixedAssetValuation.new(user: other, fixed_asset: mine, amount: 1, valued_on: Date.new(2026, 1, 1)).save!(validate: false)
    end
  end

  test "a sentence becomes a draft for review; nothing is saved and no AI is called without consent" do
    stub_method(Ai::Gateway, :complete, ->(**) { flunk "no AI call without consent" }) do
      assert_no_difference -> { Finance::FixedAsset.count } do
        post finance_fixed_asset_draft_path, params: {description: "Condo in Austin bought in 2019 for $420,000, rented at $2,400 a month"}
      end
    end
    assert_response :success
    assert_select "[data-draft-source=rules]"
    assert_select "#fixed_asset_category option[selected][value=real_estate]"
    assert_select "#fixed_asset_usage option[selected][value=income_producing]"
    assert_select "#fixed_asset_purchase_price[value='420000.0']"
    assert_select "#initial_flow_0_amount[value='2400.0']"
    assert_select "input[type=submit][value='Confirm and save']"
  end

  test "with consent, BillieWeather AI (MOCKED) fills the draft; it is saved only when the person confirms" do
    sent = nil
    payload = {"name" => "MOCKED Lake cabin", "category" => "real_estate", "usage" => "personal", "currency" => "USD", "location" => "Synthetic Lake",
               "acquired_on" => "2020-07-01", "purchase_price" => 250_000, "acquisition_costs" => 4_000, "current_value" => 310_000, "valued_on" => nil,
               "cash_flows" => [{"kind" => "insurance", "amount" => 1_800, "frequency" => "annually"}]}
    stub_method(Finance::FixedAssets::Drafting, :ai_available?, true) do
      stub_method(Ai::Gateway, :complete, ->(user:, request:, **) {
        sent = request
        DraftResult.new(DraftResponse.new(payload))
      }) do
        assert_no_difference -> { Finance::FixedAsset.count } do
          post finance_fixed_asset_draft_path, params: {description: "Our lake cabin", consent: "1"}
        end
      end
    end
    assert_equal "fixed_asset_draft", sent.schema[:name]
    assert_includes sent.messages.first[:content], "Our lake cabin"
    assert_select "[data-draft-source=ai]"
    assert_select "#fixed_asset_name[value=?]", "MOCKED Lake cabin"
    assert_select "#initial_source[value=ai_suggestion]"
    post finance_fixed_assets_path, params: {fixed_asset: {name: "MOCKED Lake cabin", category: "real_estate", usage: "personal", currency: "USD", purchase_price: "250000"},
                                             initial: {current_value: "310000", source: "ai_suggestion"}, initial_flows: {"0" => {include: "1", kind: "insurance", amount: "1800", frequency: "annually"}}}
    asset = Finance::FixedAsset.find_by!(user_id: @user.id, name: "MOCKED Lake cabin")
    assert_equal "ai_suggestion", asset.valuations.sole.source
    assert_equal [["insurance", 1800]], asset.cash_flows.map { |f| [f.kind, f.amount] }
  end

  test "documents: images are not read while OCR is off; text files fill a draft; files attach, open privately and delete" do
    prior = ENV["BILLIE_OCR_ENABLED"]
    ENV["BILLIE_OCR_ENABLED"] = "0"
    png = "\x89PNG\r\n\x1A\n".b + ("\x00" * 64)
    post finance_fixed_asset_draft_path, params: {document: upload("scan.png", "image/png", png)}
    assert_redirected_to new_finance_fixed_asset_path
    assert_equal I18n.t("billie.fixed_assets.draft.errors.ocr_off"), flash[:alert]
    post finance_fixed_asset_draft_path, params: {document: upload("appraisal.txt", "text/plain", "Appraisal: synthetic house, value $350,000, purchased 2015 for $280,000")}
    assert_response :success
    assert_select "#fixed_asset_purchase_price[value='350000.0']"

    asset = create_asset
    post attach_documents_finance_fixed_asset_path(asset), params: {documents: [upload("deed.pdf", "application/pdf", "%PDF-1.4\n%synthetic\n")]}
    assert_equal ["deed.pdf"], asset.reload.documents.map { |d| d.filename.to_s }
    document = asset.documents.first
    get document_finance_fixed_asset_path(asset, document)
    assert_response :success
    assert_includes response.headers["Content-Security-Policy"], "sandbox"
    post attach_documents_finance_fixed_asset_path(asset), params: {documents: [upload("tool.exe", "application/x-msdownload", "MZ\x90\x00".b)]}
    assert_equal I18n.t("billie.fixed_assets.documents.errors.content_type"), flash[:alert]
    assert_equal 1, asset.reload.documents.count
    delete detach_document_finance_fixed_asset_path(asset, document)
    assert_equal 0, asset.reload.documents.count
  ensure
    ENV["BILLIE_OCR_ENABLED"] = prior
  end

  test "an expected cost becomes one Recurring & Bills rule (once), shows its asset there, and leaves the forecast list" do
    asset = create_asset
    post finance_fixed_asset_cash_flows_path(asset), params: {kind: "insurance", amount: "1,800", frequency: "annually", next_due_on: (@user.finance_today + 5).iso8601}
    flow = asset.cash_flows.sole
    get finance_forecast_path
    assert_select "#forecast-fixed-assets [data-cash-flow=?]", flow.id.to_s
    get finance_fixed_assets_path
    assert_select "[data-observation=reminder_due]"
    assert_difference -> { @user.finance_recurring_rules.count }, 1 do
      post finance_fixed_asset_schedule_cash_flow_path(asset, flow), params: {account_id: checking.id}
      post finance_fixed_asset_schedule_cash_flow_path(asset, flow), params: {account_id: checking.id}
    end
    rule = flow.reload.recurring_rule
    assert_equal ["yearly", 1, "expense", "1800.0"], [rule.frequency, rule.interval, rule.template["kind"], rule.template["amount"]]
    refute rule.auto_post, "the person decides when entries are posted"
    get finance_recurring_rules_path
    assert_select "[data-fixed-asset-source] a[href*=?]", finance_fixed_asset_path(asset)
    get finance_forecast_path
    assert_select "#forecast-fixed-assets", 0
    post finance_fixed_asset_complete_cash_flow_path(asset, flow)
    assert_equal @user.finance_today + 5 + 1.year, flow.reload.next_due_on
  end

  test "AI analysis needs consent and sends no names, locations or notes (MOCKED)" do
    asset = create_asset(location: "Synthetic Secret Street 1", note: "private note")
    stub_method(Finance::FixedAssets::Insights, :ai_available?, true) do
      stub_method(Ai::Gateway, :complete, ->(**) { flunk "no AI call without consent" }) do
        post insight_finance_fixed_asset_path(asset)
      end
      sent = nil
      stub_method(Ai::Gateway, :complete, ->(user:, request:, **) {
        sent = request
        TextResult.new("MOCKED: valuation is recent.", "BillieWeather AI (mocked)")
      }) do
        post insight_finance_fixed_asset_path(asset), params: {consent: "1"}
      end
      assert_select "[data-ai-insight]", /MOCKED: valuation is recent/
      body = sent.messages.first[:content]
      %w[Synthetic\ condo Synthetic\ Secret\ Street private\ note].each { |secret| assert_not_includes body, secret }
    end
  end

  test "Overview, Accounts & Assets, Reports and AI Insight show fixed assets without double-counting loans" do
    asset = create_asset
    post finance_fixed_asset_liabilities_path(asset), params: {bank_account_id: loan_account.id}
    get finance_dashboard_path
    assert_select "#overview-fixed-assets [data-metric=fixed_value]", /\$500,000/
    assert_select "#overview-fixed-assets [data-metric=fixed_equity]", /\$200,000/
    get finance_accounts_path
    assert_select "#accounts-fixed-assets [data-metric=net_worth_total]"
    accounts = Finance::BankAccount.net_worth_for(@user)[:net_worth]
    assert_select "#accounts-fixed-assets [data-metric=net_worth_total]", /#{Regexp.escape(ActionController::Base.helpers.number_to_currency(accounts + 500_000))}/
    get finance_ledger_report_path
    assert_select "#report-fixed-assets"
    get finance_insights_path
    assert_select "#insights-fixed-assets"
  end

  test "no fixed assets: no empty panels elsewhere" do
    get finance_dashboard_path
    assert_select "#overview-fixed-assets", 0
    get finance_fixed_assets_path
    assert_select "#assets-empty"
  end

  test "Delete my financial data removes assets, their records and documents; other people's assets stay" do
    asset = create_asset
    post attach_documents_finance_fixed_asset_path(asset), params: {documents: [upload("deed.pdf", "application/pdf", "%PDF-1.4\n%synthetic\n")]}
    other = create(:onboarded_user, usage_region: "US")
    theirs = Finance::FixedAsset.create!(user: other, name: "Kept", category: "other", currency: "USD")
    Finance::DataDeletion.call(user: @user)
    assert_empty Finance::FixedAsset.where(user_id: @user.id)
    assert_empty Finance::FixedAssetValuation.where(user_id: @user.id)
    assert_empty ActiveStorage::Attachment.where(record_type: "Finance::FixedAsset", record_id: asset.id)
    assert Finance::FixedAsset.exists?(theirs.id)
  end

  test "assets persist across sessions" do
    asset = create_asset
    sign_out @user
    get finance_fixed_asset_path(asset)
    assert_response :redirect
    sign_in @user
    get finance_fixed_asset_path(asset)
    assert_select "h1", "Synthetic condo"
  end

  test "every supported language renders every Fixed Assets page without missing translations or English fallbacks" do
    asset = create_asset
    post finance_fixed_asset_cash_flows_path(asset), params: {kind: "maintenance", amount: "300", frequency: "quarterly", next_due_on: (@user.finance_today - 1).iso8601}
    post finance_fixed_asset_liabilities_path(asset), params: {bank_account_id: loan_account.id}
    english = %w[Associated\ liabilities Net\ asset\ equity Valuation\ history Linked\ transactions Income\ and\ costs Add\ asset]
    I18n.available_locales.map(&:to_s).each do |locale|
      [finance_fixed_assets_path(locale: locale), finance_fixed_asset_path(asset, locale: locale), new_finance_fixed_asset_path(locale: locale),
        edit_finance_fixed_asset_path(asset, locale: locale), finance_feature_library_path(locale: locale)].each do |path|
        get path
        assert_response :success, path
        assert_no_match(/translation[ _]missing|Translation missing/i, response.body, "#{locale} #{path}")
        next if locale == "en"
        english.each { |phrase| assert_no_match(/>\s*#{phrase}\s*</, response.body, "#{locale} #{path} shows English: #{phrase}") }
      end
      assert_select "html[lang=?]", locale if css_select("html[lang]").any?
    end
  end
end
