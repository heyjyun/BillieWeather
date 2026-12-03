require "test_helper"
require "tmpdir"
require "csv"

class NcuaImportTest < ActiveSupport::TestCase
  # `load` (not `require`) re-executes the script every time, so each test gets a fresh definition
  # instead of silently reusing another test's. The script's own top-level `def`s become private
  # methods of Object, callable here without an explicit receiver.
  setup { load Rails.root.join("tools/institution_import/ncua.rb").to_s }

  test "legal_name restores the Federal/state-chartered suffix NCUA's export truncates, case as given" do
    assert_equal "MORRIS SHEPPARD TEXARKANA Federal Credit Union", legal_name("MORRIS SHEPPARD TEXARKANA", "FCU")
    assert_equal "MEMBERS Credit Union", legal_name("MEMBERS", "FISCU")
    assert_equal "ALREADY FULL FEDERAL CREDIT UNION", legal_name("ALREADY FULL FEDERAL CREDIT UNION", "FCU")
  end

  test "titleize lowercases shouting input to a normal display name, preserving apostrophes" do
    assert_equal "The New Orleans Firemen's", titleize("THE NEW ORLEANS FIREMEN'S")
    assert_equal "Morris Sheppard Texarkana", titleize("MORRIS SHEPPARD TEXARKANA")
    # Known, accepted limitation: an all-caps acronym titleizes like any other all-caps word, since
    # the NCUA source gives no signal to tell "IBEW" apart from an ordinary shouted word.
    assert_equal "Ibew Local 123", titleize("IBEW LOCAL 123")
  end

  test "legal_name composed with titleize produces the display name the importer actually writes" do
    assert_equal "Morris Sheppard Texarkana Federal Credit Union", titleize(legal_name("MORRIS SHEPPARD TEXARKANA", "FCU"))
    assert_equal "Members Credit Union", titleize(legal_name("MEMBERS", "FISCU"))
  end

  test "ncua_import! is idempotent (upsert by source key, never duplicates or touches other sources)" do
    Dir.mktmpdir do |dir|
      schema_path = File.join(dir, "institutions.json")
      File.write(schema_path, {
        "institutions" => [
          {"id" => "wells", "display_name" => {"en" => "Wells Fargo"}, "aliases" => [], "country" => "US",
           "type" => "bank", "default_account_type_hint" => nil, "recommended_currency" => "USD",
           "category_hint" => nil, "source" => "curated"}
        ]
      }.to_json)

      csv_path = File.join(dir, "ncua.csv")
      CSV.open(csv_path, "w") do |csv|
        csv << %w[charter_number credit_union_name city state cu_type]
        csv << ["1", "MORRIS SHEPPARD TEXARKANA", "TEXARKANA", "TX", "FCU"]
      end

      ncua_import!(csv_path, schema_path)
      data = JSON.parse(File.read(schema_path))
      assert_equal 2, data["institutions"].size
      assert_includes data["institutions"].map { |i| i["id"] }, "wells"
      imported = data["institutions"].find { |i| i["source"] == "ncua:1" }
      assert_equal "Morris Sheppard Texarkana Federal Credit Union", imported["display_name"]["en"]

      # Re-running with the same input changes nothing (no duplicate row, no spurious update).
      ncua_import!(csv_path, schema_path)
      data_again = JSON.parse(File.read(schema_path))
      assert_equal 2, data_again["institutions"].size
      assert_equal data["institutions"], data_again["institutions"]

      # A later quarter renaming the same charter number updates in place rather than duplicating.
      CSV.open(csv_path, "w") do |csv|
        csv << %w[charter_number credit_union_name city state cu_type]
        csv << ["1", "MORRIS SHEPPARD TEXARKANA RENAMED", "TEXARKANA", "TX", "FCU"]
      end
      ncua_import!(csv_path, schema_path)
      data_renamed = JSON.parse(File.read(schema_path))
      assert_equal 2, data_renamed["institutions"].size
      renamed = data_renamed["institutions"].find { |i| i["source"] == "ncua:1" }
      assert_equal "Morris Sheppard Texarkana Renamed Federal Credit Union", renamed["display_name"]["en"]
    end
  end

  test "the real registry file has no duplicate ids or sources after the actual import" do
    data = Finance::InstitutionDomain::DATA
    ids = data.fetch("institutions").map { |i| i["id"] }
    sources = data.fetch("institutions").map { |i| i["source"] }.reject { |s| s == "curated" }
    assert_equal ids.uniq.size, ids.size, "duplicate institution ids"
    assert_equal sources.uniq.size, sources.size, "duplicate institution sources"
    assert data.fetch("institutions").count { |i| i["source"].to_s.start_with?("ncua:") } > 4000,
      "expected the NCUA bulk import to have landed in the committed registry"
  end
end
