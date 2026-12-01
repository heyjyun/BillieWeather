module DemoStudio
  # The synthetic financial personas. Each is a parameter set for DemoStudio::Simulator, not a dataset:
  # amounts, dates and outcomes are drawn deterministically from the workspace seed. Every name is invented.
  #
  # Accounts: currency :base or :foreign (the first extra currency, falling back to base). Liabilities
  # (credit_card, loan) carry a negative balance (owed), as Finance::BankAccount#balance does.
  # Customers: payment behaviour for receivables — the simulator draws real payment dates from it, and
  # the dates after as_of become ground truth, never ledger rows.
  # Shocks: dated events relative to as_of (negative = history, positive = future ground truth only).
  module Profiles
    ALL = {
      "stable_household" => {
        label: "Stable household", tax_profile: "personal", base_currency: "USD", foreign_default: "EUR",
        summary: "Salaried couple with a mortgage-style loan, a credit card paid in full and a euro travel account. Healthy cash flow; tests that forecasts stay calm.",
        accounts: [
          {key: "checking", name: "Everyday Checking", type: "checking", currency: :base, opening: 4200},
          {key: "savings", name: "Rainy Day Savings", type: "savings", currency: :base, opening: 9500},
          {key: "card", name: "Travel Rewards Card", type: "credit_card", currency: :base, opening: -640, credit_limit: 8000, due_day: 25},
          {key: "loan", name: "Home Equity Loan", type: "loan", currency: :base, opening: -21_400},
          {key: "travel", name: "Euro Travel Pocket", type: "savings", currency: :foreign, opening: 1200},
          {key: "brokerage", name: "Index Fund Brokerage", type: "investment", currency: :base, opening: 18_000}
        ],
        income: [
          {name: "Northwind Payroll", account: "checking", category: "Salary", amount: 3150, days: [1, 15], jitter: 0},
          {name: "Harbor Clinic Payroll", account: "checking", category: "Salary", amount: 2280, days: [5], jitter: 0},
          {name: "Brokerage Dividend", account: "brokerage", category: "Investment income", amount: 85, days: [28], jitter: 0.2, every: 3}
        ],
        bills: [
          {name: "Maple Court Mortgage Escrow", account: "checking", category: "Housing", amount: 1650, day: 2},
          {name: "Riverside Power & Water", account: "checking", category: "Utilities", amount: 118, day: 6, jitter: 0.18},
          {name: "Lumen Fiber Internet", account: "checking", category: "Internet & TV", amount: 64.99, day: 9},
          {name: "Cloudstream Video", account: "card", category: "Streaming & subscriptions", amount: 15.99, day: 7},
          {name: "Summit Mutual Insurance", account: "checking", category: "Insurance", amount: 212, day: 12}
        ],
        spending: [
          {merchant: "Green Basket Market", account: "card", category: "Groceries", per_month: 6, mean: 92, spread: 0.35},
          {merchant: "Corner Noodle House", account: "card", category: "Restaurants", per_month: 3, mean: 41, spread: 0.4},
          {merchant: "Harbor Fuel Stop", account: "card", category: "Fuel", per_month: 3, mean: 48, spread: 0.25},
          {merchant: "Pine & Thread Outfitters", account: "card", category: "Clothing & shoes", per_month: 1, mean: 76, spread: 0.6},
          {merchant: "Sunrise Pharmacy", account: "checking", category: "Pharmacy", per_month: 1, mean: 28, spread: 0.5},
          {merchant: "Café Lisboa", account: "travel", category: "Coffee & tea", per_month: 2, mean: 9, spread: 0.3, months_mod: [2, 0]}
        ],
        transfers: [
          {from: "checking", to: "savings", amount: 400, day: 16},
          {from: "checking", to: "loan", amount: 465, day: 10},
          {from: "checking", to: "card", pay_balance: true, day: 24},
          {from: "checking", to: "brokerage", amount: 250, day: 17}
        ],
        customers: [],
        shocks: [{offset: 52, name: "Atlas Auto Repair", account: "card", category: "Vehicle maintenance", amount: 980}],
        spending_growth: 0.0,
        anomalies: %w[duplicate_charge],
        fixed_assets: [{name: "Family Hatchback", category: "vehicle", price: 24_500, months_ago: 30, life_months: 96}],
        budgets: [{category: "Food & dining", amount: 950}, {category: "Shopping", amount: 200}, {category: "Transport", amount: 260}]
      },
      "freelancer_volatile" => {
        label: "Freelance designer", tax_profile: "self_employed", base_currency: "USD", foreign_default: "GBP",
        summary: "Irregular client income in two currencies, late-paying clients and a large estimated-tax payment ahead. Tests 30/60/90-day forecasting and late-payment prediction.",
        accounts: [
          {key: "checking", name: "Studio Checking", type: "checking", currency: :base, opening: 2600},
          {key: "tax", name: "Tax Reserve", type: "savings", currency: :base, opening: 1800},
          {key: "card", name: "Studio Card", type: "credit_card", currency: :base, opening: -1150, credit_limit: 5000, due_day: 20},
          {key: "fx", name: "Sterling Client Account", type: "checking", currency: :foreign, opening: 900}
        ],
        income: [],
        bills: [
          {name: "Loft Share Studio Rent", account: "checking", category: "Rent", amount: 1350, day: 1},
          {name: "Pixelforge Software", account: "card", category: "Software & services", amount: 54.99, day: 4},
          {name: "Lumen Fiber Internet", account: "checking", category: "Internet & TV", amount: 70, day: 9},
          {name: "Freelancers Health Co-op", account: "checking", category: "Medical", amount: 389, day: 14}
        ],
        spending: [
          {merchant: "Green Basket Market", account: "card", category: "Groceries", per_month: 5, mean: 74, spread: 0.35},
          {merchant: "Inkwell Coffee", account: "card", category: "Coffee & tea", per_month: 8, mean: 6.5, spread: 0.3},
          {merchant: "Metro Transit", account: "card", category: "Public transit", per_month: 2, mean: 38, spread: 0.2},
          {merchant: "Paper & Pixel Supply", account: "card", category: "Office supplies", per_month: 1, mean: 120, spread: 0.6}
        ],
        transfers: [
          {from: "checking", to: "tax", amount: 450, day: 21},
          {from: "checking", to: "card", pay_balance: true, day: 18}
        ],
        customers: [
          {name: "Bluefin Media", behavior: "prompt", per_month: 1, mean: 2600, terms: 30, currency: :base, account: "checking"},
          {name: "Oakridge Architects", behavior: "late", per_month: 0.7, mean: 3400, terms: 30, currency: :base, account: "checking"},
          {name: "Thames Lantern Ltd", behavior: "very_late", per_month: 0.6, mean: 1900, terms: 45, currency: :foreign, account: "fx"},
          {name: "Quillstone Startups", behavior: "defaulter", per_month: 0.5, mean: 2200, terms: 30, currency: :base, account: "checking"}
        ],
        shocks: [
          {offset: 41, name: "IRS Estimated Tax Payment", account: "checking", category: "Taxes", amount: 5200},
          {offset: -70, name: "Camera Body Upgrade", account: "card", category: "Electronics", amount: 1890, anomaly: "spike"}
        ],
        spending_growth: 0.01,
        anomalies: %w[duplicate_charge new_merchant],
        fixed_assets: [{name: "Design Workstation", category: "equipment", price: 4200, months_ago: 14, life_months: 48, usage: "income_producing"}],
        budgets: [{category: "Food & dining", amount: 600}, {category: "Business", amount: 350}]
      },
      "small_business" => {
        label: "Small business", tax_profile: "business", base_currency: "USD", foreign_default: "CAD",
        summary: "A catering company with payroll, supplier bills (payables), an equipment loan and many invoices, including one customer heading to bad debt. Tests cash shortfall, bad-debt risk and receivables forecasting.",
        accounts: [
          {key: "operating", name: "Operating Account", type: "checking", currency: :base, opening: 18_500},
          {key: "reserve", name: "Payroll Reserve", type: "savings", currency: :base, opening: 6000},
          {key: "card", name: "Business Card", type: "credit_card", currency: :base, opening: -2300, credit_limit: 15_000, due_day: 22},
          {key: "loan", name: "Equipment Loan", type: "loan", currency: :base, opening: -38_000},
          {key: "fx", name: "Canadian Operating", type: "checking", currency: :foreign, opening: 3500}
        ],
        income: [],
        bills: [
          {name: "Payroll — Kitchen Staff", account: "operating", category: "Professional services", amount: 9800, day: 15},
          {name: "Payroll — Kitchen Staff", account: "operating", category: "Professional services", amount: 9800, day: 30},
          {name: "Commissary Kitchen Lease", account: "operating", category: "Rent", amount: 4200, day: 1},
          {name: "Freshline Produce (supplier)", account: "operating", category: "Groceries", amount: 6100, day: 8, jitter: 0.15},
          {name: "Coastal Protein Co (supplier)", account: "operating", category: "Groceries", amount: 4300, day: 19, jitter: 0.15},
          {name: "Gridline Commercial Power", account: "operating", category: "Electricity", amount: 860, day: 11, jitter: 0.2},
          {name: "Guardian Business Insurance", account: "operating", category: "Insurance", amount: 640, day: 5}
        ],
        spending: [
          {merchant: "Depot Restaurant Supply", account: "card", category: "Office supplies", per_month: 4, mean: 260, spread: 0.5},
          {merchant: "Roadway Fleet Fuel", account: "card", category: "Fuel", per_month: 6, mean: 85, spread: 0.3},
          {merchant: "AdSpark Local Ads", account: "card", category: "Advertising", per_month: 1, mean: 450, spread: 0.4}
        ],
        transfers: [
          {from: "operating", to: "loan", amount: 1150, day: 12},
          {from: "operating", to: "card", pay_balance: true, day: 20},
          {from: "operating", to: "reserve", amount: 1000, day: 3}
        ],
        customers: [
          {name: "Lakeside Conference Center", behavior: "prompt", per_month: 3, mean: 6200, terms: 30, currency: :base, account: "operating"},
          {name: "Granite Tech Campus", behavior: "late", per_month: 2, mean: 8400, terms: 30, currency: :base, account: "operating"},
          {name: "Marigold Weddings", behavior: "prompt", per_month: 1.5, mean: 4100, terms: 14, currency: :base, account: "operating"},
          {name: "Northern Lights Events", behavior: "very_late", per_month: 1, mean: 5200, terms: 30, currency: :foreign, account: "fx"},
          {name: "Brightway Startups Inc", behavior: "defaulter", per_month: 1.2, mean: 7300, terms: 30, currency: :base, account: "operating"}
        ],
        shocks: [
          {offset: 24, name: "Walk-in Freezer Replacement", account: "operating", category: "Furniture & appliances", amount: 14_800},
          {offset: -45, name: "Freshline Produce (supplier)", account: "operating", category: "Groceries", amount: 6100, anomaly: "duplicate_bill"}
        ],
        spending_growth: 0.015,
        anomalies: %w[duplicate_charge spike],
        fixed_assets: [{name: "Refrigerated Van", category: "vehicle", price: 52_000, months_ago: 20, life_months: 84, usage: "income_producing", liability: "loan"}],
        budgets: [{category: "Business", amount: 1500}, {category: "Transport", amount: 700}]
      },
      "overextended" => {
        label: "Overextended household", tax_profile: "personal", base_currency: "EUR", foreign_default: "GBP",
        summary: "Growing card balances, a personal loan, rising spending and a pay cut. Tests cash-shortfall prediction, anomaly detection and recommendations.",
        accounts: [
          {key: "checking", name: "Girokonto", type: "checking", currency: :base, opening: 1450},
          {key: "card", name: "Everyday Credit Card", type: "credit_card", currency: :base, opening: -3900, credit_limit: 6000, due_day: 28},
          {key: "card2", name: "Store Card", type: "credit_card", currency: :base, opening: -1250, credit_limit: 2000, due_day: 15},
          {key: "loan", name: "Personal Loan", type: "loan", currency: :base, opening: -9800},
          {key: "uk", name: "UK Savings (inherited)", type: "savings", currency: :foreign, opening: 650}
        ],
        income: [
          {name: "Rheinwerk GmbH Gehalt", account: "checking", category: "Salary", amount: 2950, days: [27], jitter: 0, cut: {offset: -60, factor: 0.86}}
        ],
        bills: [
          {name: "Wohnbau Miete", account: "checking", category: "Rent", amount: 1120, day: 1},
          {name: "Stadtwerke Strom", account: "checking", category: "Electricity", amount: 96, day: 5, jitter: 0.2},
          {name: "Mobilfunk Plus", account: "checking", category: "Mobile phone", amount: 39.99, day: 8},
          {name: "Fitness Loft", account: "card", category: "Fitness", amount: 34.90, day: 3},
          {name: "Streamhaus Premium", account: "card", category: "Streaming & subscriptions", amount: 17.99, day: 11}
        ],
        spending: [
          {merchant: "Frischmarkt", account: "card", category: "Groceries", per_month: 7, mean: 64, spread: 0.35},
          {merchant: "Lieferblitz", account: "card", category: "Takeout & delivery", per_month: 6, mean: 27, spread: 0.3},
          {merchant: "Modehaus Nord", account: "card2", category: "Clothing & shoes", per_month: 2, mean: 95, spread: 0.5},
          {merchant: "Tankpunkt", account: "card", category: "Fuel", per_month: 3, mean: 58, spread: 0.2}
        ],
        transfers: [
          {from: "checking", to: "loan", amount: 310, day: 2},
          {from: "checking", to: "card", pay_fraction: 0.35, day: 26},
          {from: "checking", to: "card2", pay_fraction: 0.25, day: 13}
        ],
        customers: [],
        shocks: [
          {offset: 18, name: "Kfz-Versicherung Jahresbeitrag", account: "checking", category: "Insurance", amount: 780},
          {offset: -20, name: "Elektro Großmarkt", account: "card", category: "Electronics", amount: 1290, anomaly: "spike"}
        ],
        spending_growth: 0.035,
        anomalies: %w[duplicate_charge new_merchant spike],
        fixed_assets: [],
        budgets: [{category: "Food & dining", amount: 700}, {category: "Shopping", amount: 150}]
      }
    }.freeze

    module_function

    def keys = ALL.keys

    def fetch(key) = ALL.fetch(key.to_s)

    def options = ALL.map { |key, profile| [profile[:label], key] }
  end
end
