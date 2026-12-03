// One module per budgeting method (spec §6.1–6.8), each with its own inputs, validation and status.
// Ruby mirror: app/services/finance/budget_methods.rb; shared parity cases:
// packages/finance-core/test/fixtures/budget-methods.json (run by both test suites).
export * from "./common";
export * from "./simple";
export * from "./category";
export * from "./envelope";
export * from "./percentage";
export * from "./zeroBased";
export * from "./goal";
export * from "./revenueExpense";
export * from "./hybrid";
