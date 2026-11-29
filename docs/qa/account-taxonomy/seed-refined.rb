# Adds refined-type accounts (account taxonomy, 2026-11-28) to the synthetic "populated" preview user created by
# docs/qa/accounts-redesign/seed.rb. Isolated `accounts_preview_test` database only; synthetic data only.
#   RAILS_ENV=test DATABASE_URL=postgres:///accounts_preview_test bin/rails runner docs/qa/account-taxonomy/seed-refined.rb
abort "Refusing: not the isolated preview database" unless Rails.env.test? && ActiveRecord::Base.connection_db_config.database == "accounts_preview_test"
user = User.find_by!(email: "populated@example.invalid")
today = Date.current
order = user.finance_bank_accounts.maximum(:sort_order).to_i
[["12-month CD", "term_deposit", 10_000, "Example Credit Union", "5512", today - 5],
  ["401(k)", "retirement", 42_350, "Example Retirement Co", "0401", today - 7],
  ["Home mortgage", "mortgage", -285_400, "Example Home Lending", "7781", today - 15],
  ["Personal loan", "personal_loan", -3_000, "Example Finance", nil, today - 10],
  ["Collectibles fund", "custom", nil, nil, nil, nil]].each do |name, type, balance, bank, last4, on|
  order += 1
  account = Finance::BankAccount.create!(user: user, manual: true, name: name, custom_name: name, display_type: type, bank_name: bank, last4: last4,
    opening_balance: balance || 0, opening_balance_on: on, balance_snapshot: on.present?, balance_pending: balance.nil?, currency: "USD", sort_order: order)
  puts "#{name}: #{account.account_type}/#{account.account_subtype}"
end
# The original seed's generic "Car loan" (a plain loan) is refined by its owner to an auto loan; its balance and history stay.
car = user.finance_bank_accounts.find_by!(custom_name: "Car loan")
car.update!(display_type: "auto_loan")
puts "Car loan: #{car.account_type}/#{car.account_subtype}"
