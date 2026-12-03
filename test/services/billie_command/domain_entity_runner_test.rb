require "test_helper"

class BillieCommandDomainEntityRunnerTest < ActiveSupport::TestCase
  Runner = BillieCommand::Evals::DomainEntityRunner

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
          template: {"kind" => "expense", "merchant_name" => attrs.fetch("merchant")})
        [rule.id.to_s, ref]
      end
      Runner::Book.new(user: user, references: {"fixed_asset" => asset_refs, "recurring_rule" => rule_refs})
    end
    report = Runner.run(books: books)
    assert_equal({"fixed_asset" => 10, "recurring_rule" => 11}, report[:by_kind])
    assert_equal 21, report[:cases]
    assert_empty report[:failures]
    assert_equal report[:cases], report[:correct]
  end
end
