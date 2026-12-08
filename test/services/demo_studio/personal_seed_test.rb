require "test_helper"

# Sample data in the administrator's own Personal Workspace: exact target, exact manifest, idempotent,
# removable without touching anything else.
class DemoStudio::PersonalSeedTest < ActiveSupport::TestCase
  AS_OF = Date.new(2026, 12, 1)

  setup do
    @admin = create(:onboarded_user, email: DemoStudio::PersonalSeed::TARGET_EMAIL, usage_region: "US")
    Finance::Profile.find_or_create_by!(user: @admin).update!(currency: "USD")
    # The admin's own (non-sample) records, which must survive seeding and removal unchanged.
    @own = @admin.finance_bank_accounts.create!(name: "Admin Own Checking", account_type: "checking", currency: "USD", manual: true)
    Finance::Ledger.new(@admin).create({kind: "expense", amount: "12.34", booked_on: "2026-11-20", account_id: @own.id, category: "Groceries"}, actor: "user", origin: "manual")
    @person = create(:onboarded_user, usage_region: "US")
    account = @person.finance_bank_accounts.create!(name: "Real Checking", account_type: "checking", currency: "USD", manual: true)
    Finance::Ledger.new(@person).create({kind: "expense", amount: "9.99", booked_on: "2026-11-21", account_id: account.id, category: "Groceries"}, actor: "user", origin: "manual")
  end

  def seed = DemoStudio::PersonalSeed.new(user: @admin, as_of: AS_OF)

  # Every row of every public table except the admin's, as digests (covers tables without user_id too).
  def others_fingerprint
    connection = ActiveRecord::Base.connection
    connection.tables.sort.to_h do |table|
      quoted = connection.quote_table_name(table)
      scope = connection.column_exists?(table, :user_id) ? "WHERE user_id IS DISTINCT FROM #{@admin.id}" : ""
      [table, connection.select_value("SELECT md5(coalesce(string_agg(md5(row_to_json(r)::text), ',' ORDER BY md5(row_to_json(r)::text)), '')) FROM #{quoted} r #{scope}")]
    end
  end

  def admin_rows
    connection = ActiveRecord::Base.connection
    # The materialization engine's change log and facts are derived bookkeeping, not the admin's records.
    tables = connection.tables - Finance::Materialization::TABLES
    tables.select { |table| connection.column_exists?(table, :user_id) && connection.column_exists?(table, :id) }.sort.to_h do |table|
      derived = DemoStudio::PersonalSeed::DERIVED_COLUMNS.fetch(table, []).map { |column| " - #{connection.quote(column)}" }.join
      [table, connection.select_rows("SELECT id::text, md5((to_jsonb(r)#{derived})::text) FROM #{connection.quote_table_name(table)} r WHERE user_id = #{@admin.id}").to_h]
    end
  end

  test "target! requires the stored id and the stored email of the administrator" do
    assert_equal @admin, DemoStudio::PersonalSeed.target!(id: @admin.id, email: "admin@billieweather.com")
    assert_raises(DemoStudio::PersonalSeed::Refused) { DemoStudio::PersonalSeed.target!(id: @person.id, email: "admin@billieweather.com") }
    assert_raises(DemoStudio::PersonalSeed::Refused) { DemoStudio::PersonalSeed.target!(id: @admin.id, email: @person.email) }
    assert_raises(DemoStudio::PersonalSeed::Refused) { DemoStudio::PersonalSeed.target!(id: "9; drop", email: "admin@billieweather.com") }
    assert_raises(DemoStudio::PersonalSeed::Refused) { DemoStudio::PersonalSeed.new(user: @person) }
  end

  test "preview writes nothing" do
    before = admin_rows
    preview = seed.preview
    assert_equal before, admin_rows
    refute preview["already_seeded"]
    assert_equal 10, preview.dig("planned", "accounts")
    assert_equal %w[USD EUR GBP], preview.dig("planned", "currencies")
    assert preview.dig("planned", "entries_on_as_of") >= 3, "the current day has activity"
  end

  test "seeds a consistent, populated personal workspace once, and removes exactly it" do
    others = others_fingerprint
    own_before = admin_rows
    report = seed.call
    assert_equal "seeded", report["status"], report.inspect
    assert report["consistency"]["passed"]
    assert_equal others, others_fingerprint, "no other account's rows (and no table without user_id) changed"

    # Every pre-existing admin row is unchanged; everything new is in the manifest.
    after = admin_rows
    own_before.each { |table, rows| rows.each { |id, digest| assert_equal digest, after[table][id], "#{table} #{id} unchanged" } }
    manifest = Finance::AuditEvent.find(report["manifest_id"])
    assert_equal "SampleData", manifest.subject_type
    after.each do |table, rows|
      new_ids = rows.keys - own_before.fetch(table, {}).keys
      new_ids -= [manifest.id.to_s] if table == "finance_audit_events"
      assert_equal new_ids.sort, Array(manifest.changes_data.dig("created", table)).sort, "#{table} manifest is exact"
    end

    # Populated modules, dated through as_of and not after it.
    accounts = @admin.finance_bank_accounts.where(note: DemoStudio::PersonalSeed::NOTE)
    assert_equal 10, accounts.count
    assert_equal %w[EUR GBP USD], accounts.distinct.pluck(:currency).sort
    assert Finance::Transaction.where(user_id: @admin.id, booked_on: AS_OF).live.count >= 3
    assert_equal 0, Finance::Transaction.where(user_id: @admin.id).where("booked_on > ?", AS_OF).count
    assert Finance::Statement.where(user_id: @admin.id).count > 50
    assert Finance::ReceivableInvoice.where(user_id: @admin.id, status: "open").exists?
    assert Finance::ReceivableInvoice.where(user_id: @admin.id, status: "open").where("due_on < ?", AS_OF).exists?, "an overdue invoice"
    assert_equal 8, Finance::Budget.where(user_id: @admin.id).count
    assert Finance::Budget.where(user_id: @admin.id, category: nil, project_id: nil).one?, "a ledger-wide monthly limit"
    assert Finance::RecurringRule.where(user_id: @admin.id).where("template->>'kind' = 'transfer'").count == 2
    assert Finance::RecurringRule.where(user_id: @admin.id).where("next_on > ?", AS_OF).count >= 15
    assert_equal 3, Finance::FixedAsset.where(user_id: @admin.id).count
    assert_equal 2, Finance::FixedAssetLiability.where(user_id: @admin.id).count
    assert_equal 4, Finance::FixedAssetValuation.where(user_id: @admin.id).count
    assert Finance::Receipt.where(user_id: @admin.id).count >= 5
    assert @admin.finance_insights.general.exists?
    card2 = accounts.find_by(name: "Everyday Cash Back Card")
    assert card2.balance(as_of: AS_OF).negative?, "a card carries a balance"

    # Idempotent: a second run writes nothing.
    snapshot = admin_rows
    assert_equal "already_seeded", seed.call["status"]
    assert_equal snapshot, admin_rows

    # Dry-run removal changes nothing; removal restores exactly the pre-seed state.
    dry = seed.remove!(dry_run: true)
    assert_equal "dry_run", dry["status"]
    assert_equal snapshot, admin_rows
    removed = seed.remove!
    assert_equal "removed", removed["status"], removed.inspect
    assert_equal own_before, admin_rows, "only the sample data was removed"
    assert_equal removed["profile_derived_before_seed"], removed["profile_derived_after"], "derived cash balance re-derived to its pre-seed value"
    assert_equal others, others_fingerprint
    assert_equal "nothing_to_remove", seed.remove!["status"]
  end

  test "removal refuses, changing nothing, when an unmarked row references sample data" do
    seed.call
    sample = @admin.finance_bank_accounts.find_by!(name: "Everyday Checking")
    Finance::Ledger.new(@admin).create({kind: "expense", amount: "5.00", booked_on: AS_OF.iso8601, account_id: sample.id, category: "Groceries"}, actor: "user", origin: "manual")
    before = admin_rows
    assert_raises(DemoStudio::PersonalSeed::Refused) { seed.remove! }
    assert_equal before, admin_rows
  end
end
