require "test_helper"

class BillieCommandDomainEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::DomainEntityRunner
  # Open: cross-language brand names (特斯拉 for Tesla), kinds named instead of names ("car", "my laptop"),
  # and Traditional/Simplified spelling (勞力士手錶 for 劳力士手表).
  KNOWN_OPEN = %w[dv_dom_007 dv_dom_013 dv_dom_027 dv_dom_033].freeze

  test "curated asset and recurring-rule mentions exercise actual owner-scoped PostgreSQL lookups without writes" do
    books = JSON.parse(Runner::ROOT.join("books.json").read).transform_values do |spec|
      user = create(:onboarded_user)
      asset_refs = spec.fetch("fixed_asset").to_h do |ref, attrs|
        asset = Finance::FixedAsset.create!(user: user, name: attrs.fetch("name"), category: "equipment", currency: "USD",
          archived_at: (Time.current if attrs["archived"]), disposed_on: (Date.new(2026, 6, 1) if attrs["disposed"]))
        [asset.id.to_s, ref]
      end
      rule_refs = spec.fetch("recurring_rule").to_h do |ref, attrs|
        rule = user.finance_recurring_rules.create!(name: attrs.fetch("name"), frequency: "monthly", interval: 1, start_on: Date.new(2026, 12, 1),
          template: {"kind" => "expense", "merchant_name" => attrs.fetch("merchant")}, paused: attrs["paused"] == true)
        [rule.id.to_s, ref]
      end
      Runner::Book.new(user: user, references: {"fixed_asset" => asset_refs, "recurring_rule" => rule_refs})
    end
    report = Runner.run(books: books)
    kinds = Runner::ROOT.join("candidate.jsonl").each_line.map { |line| JSON.parse(line).fetch("entity_kind") }.tally
    assert_equal kinds, report[:by_kind]
    assert_operator report[:cases], :>=, 84
    # Mentions a careful person resolves but the lookups cannot yet (see KNOWN_OPEN). Any other miss is a regression.
    assert_empty report[:failures] - KNOWN_OPEN, "new entity failures"
    assert_equal report[:cases] - report[:failures].size, report[:correct]
  end
end
