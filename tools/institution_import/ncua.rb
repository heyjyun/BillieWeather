#!/usr/bin/env ruby
# frozen_string_literal: true

# Bulk-import pipeline for the Global Institution Registry (docs/research/institution-registry-sources.md),
# NCUA source. Appends/updates US federally-insured credit unions into
# packages/finance-core/schema/institutions.json from NCUA's own public "Credit Union and Call
# Report Data" (https://ncua.gov/analysis/credit-union-corporate-call-report-data), explicitly
# licensed as a U.S. Government Work (https://www.usa.gov/government-works) per its data.gov catalog
# entry -- confirmed safe to redistribute. Do NOT point this at any other NCUA dataset (Corporate
# Credit Union Data, Economic Data, AskNCUA Data are explicitly "not released to the public" /
# "not subject to open license requirements" per their own catalog entries).
#
# Input is a CSV with columns: charter_number,credit_union_name,city,state,cu_type (cu_type is
# "FCU" federally-chartered or "FISCU" federally-insured state-chartered; both are in-scope). NCUA
# publishes the source data as a quarterly .xlsx (no CSV export on the page as of this writing) --
# convert it first, e.g.:
#   python3 -c "
#   import csv, sys, openpyxl
#   wb = openpyxl.load_workbook(sys.argv[1], read_only=True, data_only=True)
#   ws = wb[wb.sheetnames[0]]
#   rows = ws.iter_rows(values_only=True)
#   next(rows)
#   w = csv.writer(open(sys.argv[2], 'w', newline=''))
#   w.writerow(['charter_number','credit_union_name','city','state','cu_type'])
#   for r in rows:
#       if r[0] is None or r[2] is None: continue
#       w.writerow([r[0], str(r[2]).strip(), str(r[4] or '').strip(), str(r[5] or '').strip(), r[7]])
#   " FederallyInsuredCreditUnions_YYYYqQ.xlsx ncua_fi_credit_unions.csv
#
# Usage: ruby tools/institution_import/ncua.rb path/to/ncua_fi_credit_unions.csv
# (stdlib only -- no Rails load required/supported)
#
# Idempotent: keyed by source "ncua:<charter_number>", so re-running with a newer quarter's file
# upserts (updates the name if NCUA's own record changed, e.g. a merger/rename) rather than
# duplicating rows. Never touches curated (source: "curated") or any other source's rows.

require "json"
require "csv"

SCHEMA_PATH = File.expand_path("../../packages/finance-core/schema/institutions.json", __dir__)

# NCUA's directory truncates the legal suffix; restore it from the charter type so the name reads
# naturally in the picker. FCU = federally chartered ("... Federal Credit Union"); FISCU = federally
# insured, state-chartered (not "federal" -- just "... Credit Union").
def legal_name(raw_name, cu_type)
  suffix = (cu_type == "FCU") ? "Federal Credit Union" : "Credit Union"
  base = raw_name.strip
  return base if base.upcase.end_with?(suffix.upcase)
  "#{base} #{suffix}"
end

# Title-case each word. The NCUA export is entirely uppercase, so there is no signal in the source
# data to distinguish a genuine acronym ("IBEW") from an ordinary word that is merely uppercase
# because the whole field is -- this simplifies to "Ibew", a known, accepted cosmetic limitation.
# Exact case-sensitive matching is never relied on for search (Finance::InstitutionDomain.search
# downcases everything), and the raw original name survives in `aliases` either way.
def titleize(name)
  name.split(/(\s+|-)/).map do |token|
    next token if token.match?(/\A\s*\z/) || token == "-"
    token[0] ? token[0].upcase + token[1..].to_s.downcase : token
  end.join
end

def ncua_import!(csv_path, schema_path = SCHEMA_PATH)
  data = JSON.parse(File.read(schema_path))
  institutions = data.fetch("institutions")
  by_source = institutions.each_with_object({}) { |row, h| h[row["source"]] = row if row["source"] }
  existing_ids = institutions.each_with_object({}) { |row, h| h[row["id"]] = true }

  added = 0
  updated = 0
  skipped_duplicate_id = 0

  CSV.foreach(csv_path, headers: true) do |row|
    charter = row["charter_number"].to_s.strip
    next if charter.empty?
    raw_name = row["credit_union_name"].to_s.strip
    next if raw_name.empty?
    cu_type = row["cu_type"].to_s.strip
    source = "ncua:#{charter}"
    display = titleize(legal_name(raw_name, cu_type))
    id = "ncua-#{charter}"

    entry = {
      "id" => id,
      "display_name" => {"en" => display},
      "aliases" => ([raw_name.strip] - [display]),
      "country" => "US",
      "type" => "credit_union",
      "default_account_type_hint" => nil,
      "recommended_currency" => "USD",
      "category_hint" => nil,
      "source" => source
    }

    if (existing = by_source[source])
      if existing["display_name"] != entry["display_name"] || existing["aliases"] != entry["aliases"]
        existing.merge!(entry)
        updated += 1
      end
    elsif existing_ids[id]
      # id collision with a differently-sourced row (should not happen given the "ncua-" prefix,
      # but never silently overwrite another source's row).
      skipped_duplicate_id += 1
    else
      institutions << entry
      existing_ids[id] = true
      added += 1
    end
  end

  data["institutions"] = institutions
  File.write(schema_path, JSON.pretty_generate(data) + "\n")
  puts "NCUA import: #{added} added, #{updated} updated, #{skipped_duplicate_id} id collisions skipped, " \
       "#{institutions.count { |r| r["source"].to_s.start_with?("ncua:") }} total NCUA rows now in the registry."
end

if __FILE__ == $0
  path = ARGV.first || raise("usage: ncua.rb path/to/ncua_fi_credit_unions.csv")
  ncua_import!(path)
end
