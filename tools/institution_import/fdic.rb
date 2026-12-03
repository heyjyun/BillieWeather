#!/usr/bin/env ruby
# Import a complete active US BankFind institutions JSON export, sorted by CERT.
# https://api.fdic.gov/banks/institutions?filters=ACTIVE%3A1&fields=CERT%2CNAME%2CACTIVE%2CSTALP%2CCITY&sort_by=CERT&sort_order=ASC&limit=10000&format=json
# License and dataset scope: docs/research/institution-registry-sources.md.
require "json"
require "tempfile"

input = JSON.parse(File.read(ARGV.fetch(0)))
rows = input.fetch("data").map { |item| item.fetch("data") }
abort "Incomplete FDIC export" unless rows.any? && rows.size == Integer(input.fetch("meta").fetch("total"))
schema = File.expand_path("../../packages/finance-core/schema/institutions.json", __dir__)
registry = JSON.parse(File.read(schema))
institutions = registry.fetch("institutions")
by_id = institutions.to_h { |entry| [entry.fetch("id"), entry] }
seen = {}
rows.sort_by { |row| Integer(row.fetch("CERT")) }.each do |row|
  cert = Integer(row.fetch("CERT"))
  name = row.fetch("NAME").strip
  abort "Invalid FDIC record" unless cert.positive? && !seen[cert] && row.fetch("ACTIVE").to_s == "1" && !name.empty?
  seen[cert] = true
  id = "fdic-#{cert}"
  source = "fdic:#{cert}"
  existing = by_id[id]
  abort "Conflicting registry ID #{id}" if existing && existing.fetch("source") != source
  entry = {"id" => id, "display_name" => {"en" => name},
           "aliases" => ["#{name}, #{row.fetch("CITY")}, #{row.fetch("STALP")}"],
           "country" => "US", "type" => "bank", "default_account_type_hint" => nil,
           "recommended_currency" => "USD", "category_hint" => nil, "source" => source}
  existing ? existing.replace(entry) : institutions << entry
end
Tempfile.create(["institutions-", ".json"], File.dirname(schema)) do |file|
  file.write(JSON.pretty_generate(registry) + "\n")
  file.flush
  file.chmod(File.stat(schema).mode & 0o777)
  File.rename(file.path, schema)
end
puts "Imported #{rows.size} active FDIC institutions."
