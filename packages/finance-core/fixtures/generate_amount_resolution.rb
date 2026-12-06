# Generates packages/finance-core/fixtures/amount-resolution.json `expected` from the Ruby Resolver.
# Usage (repo root): bundle exec ruby packages/finance-core/fixtures/generate_amount_resolution.rb .
require "json"
require "bigdecimal"
require "active_support"
require "active_support/core_ext/object/blank"
root = ARGV.fetch(0)
require File.join(root, "app/services/finance/fx/registry.rb")
require File.join(root, "app/services/finance/amounts/resolver.rb")

def alloc(settled, currency, original, on, rate: nil, from: nil, source: "none")
  {settled_amount: settled, settled_currency: currency, original_amount: original, settlement_date: on, rate: rate, rate_from: from, rate_source: source}
end

usd = ->(a) { {amount: a, currency: "USD"} }
cases = [
  ["same_currency_manual_posted", {recorded: {amount: "-58.20", currency: "CNY"}, original: {amount: "-58.20", currency: "CNY"}, user_entered: true,
                                   bank_posting_status: "posted", settlement_status: "not_required", allocations: []}],
  ["pending_usd_on_cny_card", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                               bank_posting_status: "pending", settlement_status: "unsettled", allocations: []}],
  ["usd_settled_in_cny_derived_rate", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                                       bank_posting_status: "posted", settlement_status: "settled",
                                       allocations: [alloc("-725.00", "CNY", "-100.00", "2026-11-03", rate: "7.25", from: "USD", source: "derived")]}],
  ["usd_settled_in_usd_dual_currency_card", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                                             bank_posting_status: "posted", settlement_status: "settled", allocations: [alloc("-100.00", "USD", "-100.00", "2026-11-03")]}],
  ["partial_settlement_known_portion", {recorded: usd["-200.00"], original: usd["-200.00"], user_entered: true,
                                        bank_posting_status: "pending", settlement_status: "partially_settled",
                                        allocations: [alloc("-725.00", "CNY", "-100.00", "2026-11-03", rate: "7.25", from: "USD", source: "derived")]}],
  ["partial_settlement_unknown_portion", {recorded: usd["-200.00"], original: usd["-200.00"], user_entered: true,
                                          bank_posting_status: "pending", settlement_status: "partially_settled", allocations: [alloc("-725.00", "CNY", nil, "2026-11-03")]}],
  ["partial_settlement_fully_allocated_original", {recorded: usd["-200.00"], original: usd["-200.00"], user_entered: true,
                                                   bank_posting_status: "pending", settlement_status: "partially_settled",
                                                   allocations: [alloc("-1450.00", "CNY", "-200.00", "2026-11-03", rate: "7.25", from: "USD", source: "derived")]}],
  ["two_settlements_one_transaction", {recorded: usd["-200.00"], original: usd["-200.00"], user_entered: true,
                                       bank_posting_status: "posted", settlement_status: "settled",
                                       allocations: [alloc("-725.00", "CNY", "-100.00", "2026-11-03", rate: "7.25", from: "USD", source: "derived"),
                                         alloc("-730.00", "CNY", "-100.00", "2026-11-05", rate: "7.3", from: "USD", source: "derived")]}],
  ["one_settlement_two_transactions_first", {recorded: usd["-120.00"], original: usd["-120.00"], user_entered: true,
                                             bank_posting_status: "posted", settlement_status: "settled",
                                             allocations: [alloc("-870.00", "CNY", "-120.00", "2026-11-04", rate: "7.25", from: "USD", source: "derived")]}],
  ["one_settlement_two_transactions_second", {recorded: usd["-80.00"], original: usd["-80.00"], user_entered: true,
                                              bank_posting_status: "posted", settlement_status: "settled",
                                              allocations: [alloc("-580.00", "CNY", "-80.00", "2026-11-04", rate: "7.25", from: "USD", source: "derived")]}],
  ["refund_settled_in_cny", {recorded: usd["50.00"], original: usd["50.00"], user_entered: true,
                             bank_posting_status: "posted", settlement_status: "settled",
                             allocations: [alloc("362.50", "CNY", "50.00", "2026-11-10", rate: "7.25", from: "USD", source: "derived")]}],
  ["refund_pending_foreign", {recorded: usd["50.00"], original: usd["50.00"], user_entered: true,
                              bank_posting_status: "pending", settlement_status: "unsettled", allocations: []}],
  ["imported_row_original_unknown", {recorded: {amount: "-725.00", currency: "CNY"}, original: nil, user_entered: false,
                                     bank_posting_status: "posted", settlement_status: "not_required", allocations: []}],
  ["imported_row_foreign_column_original", {recorded: {amount: "-725.00", currency: "CNY"}, original: usd["-100.00"], user_entered: false,
                                            bank_posting_status: "posted", settlement_status: "not_required", allocations: []}],
  ["original_currency_without_amount", {recorded: {amount: "-725.00", currency: "CNY"}, original: {amount: nil, currency: "USD"}, user_entered: false,
                                        bank_posting_status: "pending", settlement_status: "unsettled", allocations: []}],
  ["recorded_amount_unknown_unsettled", {recorded: {amount: nil, currency: "USD"}, original: nil, user_entered: true,
                                         bank_posting_status: "pending", settlement_status: "unsettled", allocations: []}],
  ["disclosed_bank_rate", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                           bank_posting_status: "posted", settlement_status: "settled",
                           allocations: [alloc("-724.81", "CNY", "-100.00", "2026-11-03", rate: "7.2481", from: "USD", source: "disclosed")]}],
  ["settled_without_rate_foreign", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                                    bank_posting_status: "posted", settlement_status: "settled", allocations: [alloc("-731.40", "CNY", "-100.00", "2026-11-03")]}],
  ["cancelled_unsettled", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                           bank_posting_status: "cancelled", settlement_status: "unsettled", allocations: []}],
  ["cancelled_not_required", {recorded: {amount: "-58.20", currency: "CNY"}, original: nil, user_entered: false,
                              bank_posting_status: "cancelled", settlement_status: "not_required", allocations: []}],
  ["pending_not_required_same_currency", {recorded: {amount: "-58.20", currency: "CNY"}, original: nil, user_entered: false,
                                          bank_posting_status: "pending", settlement_status: "not_required", allocations: []}],
  ["reversed_not_required", {recorded: {amount: "-58.20", currency: "CNY"}, original: {amount: "-58.20", currency: "CNY"}, user_entered: true,
                             bank_posting_status: "reversed", settlement_status: "not_required", allocations: []}],
  ["reversed_after_settlement", {recorded: usd["-100.00"], original: usd["-100.00"], user_entered: true,
                                 bank_posting_status: "reversed", settlement_status: "settled",
                                 allocations: [alloc("-725.00", "CNY", "-100.00", "2026-11-03", rate: "7.25", from: "USD", source: "derived")]}],
  ["jpy_zero_decimals_half_even_down", {recorded: {amount: "-1234.50", currency: "JPY"}, original: {amount: "-1234.50", currency: "JPY"}, user_entered: true,
                                        bank_posting_status: "pending", settlement_status: "unsettled", allocations: []}],
  ["jpy_zero_decimals_half_even_up", {recorded: {amount: "-1235.50", currency: "JPY"}, original: {amount: "-1235.50", currency: "JPY"}, user_entered: true,
                                      bank_posting_status: "posted", settlement_status: "not_required", allocations: []}],
  ["jpy_settled_in_usd", {recorded: {amount: "-1500", currency: "JPY"}, original: {amount: "-1500", currency: "JPY"}, user_entered: true,
                          bank_posting_status: "posted", settlement_status: "settled",
                          allocations: [alloc("-10.05", "USD", "-1500", "2026-11-06", rate: "0.0067", from: "JPY", source: "derived")]}],
  ["kwd_three_decimals_settled_in_usd", {recorded: {amount: "-12.3455", currency: "KWD"}, original: {amount: "-12.3455", currency: "KWD"}, user_entered: true,
                                         bank_posting_status: "posted", settlement_status: "settled",
                                         allocations: [alloc("-40.17", "USD", "-12.3455", "2026-11-06", rate: "3.253816370337", from: "KWD", source: "derived")]}],
  ["bhd_three_decimals_pending", {recorded: {amount: "-7.2505", currency: "BHD"}, original: {amount: "-7.2505", currency: "BHD"}, user_entered: true,
                                  bank_posting_status: "pending", settlement_status: "unsettled", allocations: []}],
  ["bhd_partial_settlement_remaining", {recorded: {amount: "-10.000", currency: "BHD"}, original: {amount: "-10.000", currency: "BHD"}, user_entered: true,
                                        bank_posting_status: "pending", settlement_status: "partially_settled",
                                        allocations: [alloc("-10.64", "USD", "-4.0005", "2026-11-06", rate: "2.66", from: "BHD", source: "disclosed")]}],
  ["mixed_settlement_currencies", {recorded: usd["-200.00"], original: usd["-200.00"], user_entered: true,
                                   bank_posting_status: "posted", settlement_status: "settled",
                                   allocations: [alloc("-725.00", "CNY", "-100.00", "2026-11-03", rate: "7.25", from: "USD", source: "derived"), alloc("-100.00", "USD", "-100.00", "2026-11-04")]}]
]

out = cases.map do |name, facts|
  facts_json = JSON.parse(JSON.generate(facts))
  begin
    {name: name, facts: facts_json, expected: JSON.parse(JSON.generate(Finance::Amounts::Resolver.resolve(facts_json)))}
  rescue ArgumentError => e
    {name: name, facts: facts_json, error: e.message}
  end
end
puts JSON.pretty_generate({cases: out})
