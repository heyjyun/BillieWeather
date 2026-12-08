// Generates statements.csv: SYNTHETIC data for exercising the real-data evaluator. Every line, name, phone number,
// card and reference below is invented; merchants are public brand names. Deterministic (seeded). Run:
//   node tools/nlp-real-eval/fixtures/synthetic/generate.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let seed = 20261208;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (list) => list[Math.floor(rand() * list.length)];
const digits = (n) => Array.from({ length: n }, () => Math.floor(rand() * 10)).join("");
const hex = (n) => Array.from({ length: n }, () => "0123456789ABCDEF"[Math.floor(rand() * 16)]).join("");

// [description template, category key, kind, merchant, minor amount range, account type]
const TEMPLATES = [
  ["STARBUCKS STORE #{d4} SEATTLE WA", "food.coffee", "expense", "starbucks", [400, 900], "credit_card"],
  ["SQ *BLUE BOTTLE COFFEE {d4}", "food.coffee", "expense", "blue bottle", [450, 800], "credit_card"],
  ["WHOLEFDS MKT #{d5} AUSTIN TX", "food.groceries", "expense", "whole foods", [2500, 14000], "credit_card"],
  ["TRADER JOES #{d3} PORTLAND OR", "food.groceries", "expense", "trader joe's", [2000, 9000], "checking"],
  ["CHIPOTLE 0{d4} DENVER CO", "food.restaurants", "expense", "chipotle", [900, 2200], "credit_card"],
  ["UBER *EATS HELP.UBER.COM {h8}", "food.takeout", "expense", "uber eats", [1500, 4200], "credit_card"],
  ["DOORDASH*PIZZA PLACE {h8}", "food.takeout", "expense", "doordash", [1800, 4500], "credit_card"],
  ["SHELL OIL {d8} HOUSTON TX", "transport.fuel", "expense", "shell", [3000, 7500], "credit_card"],
  ["CHEVRON {d7}", "transport.fuel", "expense", "chevron", [3000, 7000], "credit_card"],
  ["UBER *TRIP {h8} HELP.UBER.COM", "transport.rideshare", "expense", "uber", [800, 3500], "credit_card"],
  ["LYFT *RIDE {d3}-{d4}", "transport.rideshare", "expense", "lyft", [900, 3000], "credit_card"],
  ["AMZN MKTP US*{h9}", "shopping.household", "expense", "amazon", [1200, 9000], "credit_card"],
  ["BEST BUY {d8} MINNEAPOLIS MN", "shopping.electronics", "expense", "best buy", [4000, 120000], "credit_card"],
  ["NIKE.COM {d9}", "shopping.clothing", "expense", "nike", [5000, 18000], "credit_card"],
  ["NETFLIX.COM LOS GATOS CA", "entertainment.streaming", "expense", "netflix", [999, 1999], "credit_card"],
  ["SPOTIFY USA {d8}", "entertainment.streaming", "expense", "spotify", [999, 1199], "credit_card"],
  ["PAYPAL *STEAMGAMES {d10}", "entertainment.games", "expense", "steam", [1999, 5999], "credit_card"],
  ["CVS/PHARMACY #{d5}", "health.pharmacy", "expense", "cvs", [800, 6000], "credit_card"],
  ["PLANET FITNESS {d6}", "health.fitness", "expense", "planet fitness", [1000, 2500], "checking"],
  ["DELTA AIR LINES {d13}", "travel.flights", "expense", "delta", [20000, 80000], "credit_card"],
  ["MARRIOTT {d9} BOSTON MA", "travel.lodging", "expense", "marriott", [15000, 60000], "credit_card"],
  ["VERIZON WIRELESS PAYMENTS {d8}", "utilities.mobile", "expense", "verizon", [4500, 9000], "checking"],
  ["COMCAST CABLE COMM {d10}", "utilities.internet", "expense", "comcast", [6000, 9500], "checking"],
  ["PG&E WEB ONLINE {d10}", "utilities.electricity", "expense", "pg&e", [5000, 22000], "checking"],
  ["GEICO *AUTO {d8}", "financial.insurance", "expense", "geico", [8000, 16000], "checking"],
  ["MONTHLY SERVICE FEE", "financial.bank_fees", "expense", "", [1200, 1200], "checking"],
  ["ACME CORP PAYROLL DIRECT DEP {d9}", "income.salary", "income", "", [250000, 420000], "checking"],
  ["INTEREST PAID", "income.investment_income", "income", "", [100, 4000], "savings"],
  ["PAYMENT THANK YOU {d10}", "transfers", "card_payment", "", [30000, 200000], "credit_card"],
  ["ONLINE TRANSFER TO SAV XXXXXX{d4}", "transfers", "transfer", "", [10000, 100000], "checking"],
  ["ZELLE PAYMENT TO {name} CONF# {h8}", "transfers", "transfer", "", [2000, 60000], "checking"],
  ["VENMO PAYMENT {name} {d10}", "transfers", "transfer", "", [1000, 25000], "checking"],
  ["ZELLE FROM {name} REF {d9}", "income.gifts_received", "income", "", [2000, 40000], "checking"],
  ["ATM WITHDRAWAL {d6} SAN JOSE CA", "transfers", "transfer", "", [2000, 20000], "checking"],
  ["CALL 415-555-{d4} PIZZA DELI", "food.restaurants", "expense", "", [1500, 3500], "credit_card"],
  ["RECEIPT SENT TO jordan.example{d3}@example.com TARGET", "shopping.household", "expense", "target", [1500, 8000], "credit_card"],
  ["支付宝-滴滴出行", "transport.rideshare", "expense", "滴滴出行", [1200, 4500], "checking"],
  ["支付宝-肯德基", "food.restaurants", "expense", "肯德基", [2000, 6000], "checking"],
  ["微信支付-美团外卖", "food.takeout", "expense", "美团", [2500, 7000], "checking"],
  ["微信支付-瑞幸咖啡", "food.coffee", "expense", "瑞幸咖啡", [1200, 2400], "checking"],
  ["淘宝-天猫超市 订单号{d12}", "shopping.household", "expense", "天猫", [3000, 15000], "checking"],
  ["京东商城 订单{d12}", "shopping.electronics", "expense", "京东", [5000, 90000], "checking"],
  ["微信转账-{cnname}", "transfers", "transfer", "", [5000, 100000], "checking"],
  ["转账给{cnname} 尾号{d4}", "transfers", "transfer", "", [5000, 100000], "checking"],
  ["信用卡还款 卡号{d16}", "transfers", "card_payment", "", [100000, 500000], "checking"],
  ["工资 代发 {d10}", "income.salary", "income", "", [800000, 1500000], "checking"],
  ["ローソン 渋谷店", "food.groceries", "expense", "ローソン", [300, 1500], "cash"],
  ["스타벅스 강남점", "food.coffee", "expense", "스타벅스", [4500, 7000], "credit_card"],
];
const NAMES = ["Alex Rivera", "Jordan Lee", "Sam Okafor", "Riley Chen", "Casey Novak", "Morgan Patel", "Taylor Brooks", "Avery Kim"];
const CN_NAMES = ["张伟", "王芳", "李娜", "刘洋", "陈静", "赵磊"];
const INSTITUTIONS = [["Synthetic Bank A", "csv"], ["Synthetic Card B", "pdf"], ["Synthetic Pay C", "ofx"]];
const SOURCES = ["user", "user", "user", "manual", "rule", "auto", "ai", "legacy", "file"];

const fill = (text) => text
  .replace(/\{d(\d+)\}/g, (_, n) => digits(Number(n)))
  .replace(/\{h(\d+)\}/g, (_, n) => hex(Number(n)))
  .replace("{name}", () => pick(NAMES).toUpperCase())
  .replace("{cnname}", () => pick(CN_NAMES));

const csvCell = (value) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));
const rows = [["description", "amount_cents", "currency", "category", "category_source", "kind", "normalized_merchant", "institution", "account_type", "format"]];
for (let i = 0; i < 400; i++) {
  const [template, key, kind, merchant, [low, high], accountType] = pick(TEMPLATES);
  const magnitude = low + Math.floor(rand() * (high - low + 1));
  const amount = kind === "income" ? magnitude : kind === "card_payment" ? magnitude : -magnitude;
  const [institution, format] = pick(INSTITUTIONS);
  const source = pick(SOURCES);
  rows.push([fill(template), amount, "USD", key, source, kind, merchant, institution, accountType, format]);
}
const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, "statements.csv"), rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n");
console.log(`wrote ${rows.length - 1} synthetic rows`);
