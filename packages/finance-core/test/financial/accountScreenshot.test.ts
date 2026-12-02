// Account screenshots: every amount gets a role, and the balance is never a limit or available credit.
// Synthetic screens in every interface language (en, zh-CN, zh-TW, ja, ko, es).
import { NEVER_BALANCE, readAccountScreenshot, screenshotBalanceText, type AmountRole } from "../../src";

type Case = { name: string; text: string; kind: string; balance: string; owed?: boolean; roles: Array<[string, AmountRole]> };

// The two confusions that matter, per language: a credit limit is never debt, available credit is never the balance.
const CONFUSIONS: Case[] = [
  { name: "en: limit, available and balance on separate lines", kind: "credit_card", balance: "800.00", owed: true,
    text: "Chase credit card ending in 1234\nCredit limit $5,000.00\nAvailable credit $4,200.00\nCurrent balance $800.00",
    roles: [["5000.00", "credit_limit"], ["4200.00", "available_credit"], ["800.00", "current_balance"]] },
  { name: "en: stacked labels (label above the figure)", kind: "credit_card", balance: "800.00", owed: true,
    text: "Chase credit card\nAvailable credit\n$4,200.00\nCurrent balance\n$800.00\nCredit limit\n$5,000.00",
    roles: [["4200.00", "available_credit"], ["800.00", "current_balance"], ["5000.00", "credit_limit"]] },
  { name: "en: only a limit and available credit: no balance is proposed", kind: "credit_card", balance: "",
    text: "Chase credit card\nCredit line: $5,000.00\nAvailable to spend $4,200.00", roles: [["5000.00", "credit_limit"], ["4200.00", "available_credit"]] },
  { name: "en: balance and limit on one line", kind: "credit_card", balance: "800.00", owed: true,
    text: "Visa ending in 1234\nBalance $800.00 of $5,000.00 limit", roles: [["800.00", "current_balance"], ["5000.00", "credit_limit"]] },
  { name: "zh-CN: 可用额度 / 信用额度 / 当前余额", kind: "credit_card", balance: "8000.00", owed: true,
    text: "招商银行 信用卡 尾号1234\n信用额度 ¥50,000.00\n可用额度 ¥42,000.00\n当前余额 ¥8,000.00",
    roles: [["50000.00", "credit_limit"], ["42000.00", "available_credit"], ["8000.00", "current_balance"]] },
  { name: "zh-CN: 可透支余额 and 授信余额 are available credit, not debt", kind: "credit_card", balance: "",
    text: "招商银行 信用卡\n可透支余额 ¥50,000.00\n授信余额 50,000.00元", roles: [["50000.00", "available_credit"]] },
  { name: "zh-TW: 信用額度 / 可用額度 / 已用額度", kind: "credit_card", balance: "3200", owed: true,
    text: "國泰世華 信用卡\n信用額度 NT$100,000\n可用額度 NT$96,800\n已用額度 NT$3,200",
    roles: [["100000.00", "credit_limit"], ["96800.00", "available_credit"], ["3200.00", "outstanding_debt"]] },
  { name: "zh-TW: 信用餘額 is available credit", kind: "credit_card", balance: "",
    text: "招商銀行 信用卡\n信用餘額 50,000.00元", roles: [["50000.00", "available_credit"]] },
  { name: "ja: ご利用可能額 / ご利用限度額 / ご利用残高", kind: "credit_card", balance: "80000", owed: true,
    text: "三菱UFJ銀行 クレジットカード\nご利用限度額 ¥500,000\nご利用可能額 ¥420,000\nご利用残高 ¥80,000",
    roles: [["500000.00", "credit_limit"], ["420000.00", "available_credit"], ["80000.00", "outstanding_debt"]] },
  { name: "ja: ショッピング枠残高 is what remains, not debt", kind: "credit_card", balance: "",
    text: "クレジットカード\nショッピング枠 ¥500,000\nショッピング枠残高 ¥420,000", roles: [["500000.00", "credit_limit"], ["420000.00", "available_credit"]] },
  { name: "ko: 이용한도 / 이용가능한도 / 이용금액", kind: "credit_card", balance: "800000", owed: true,
    text: "국민은행 신용카드\n이용한도 5,000,000원\n이용가능한도 4,200,000원\n이용금액 800,000원",
    roles: [["5000000.00", "credit_limit"], ["4200000.00", "available_credit"], ["800000.00", "outstanding_debt"]] },
  { name: "ko: 사용가능 잔액 is available credit even next to 현재 잔액", kind: "credit_card", balance: "800000", owed: true,
    text: "국민은행 신용카드\n사용가능 잔액 4,200,000원\n현재 잔액 800,000원", roles: [["4200000.00", "available_credit"], ["800000.00", "current_balance"]] },
  { name: "es: límite / crédito disponible / saldo actual (European decimals)", kind: "credit_card", balance: "800.00", owed: true,
    text: "Santander tarjeta de crédito\nLímite de crédito 5.000,00 €\nCrédito disponible 4.200,00 €\nSaldo actual 800,00 €",
    roles: [["5000.00", "credit_limit"], ["4200.00", "available_credit"], ["800.00", "current_balance"]] },
  { name: "es: saldo disponible on a card is available credit", kind: "credit_card", balance: "",
    text: "BBVA tarjeta de crédito\nSaldo disponible 4.200,00 €\nLínea de crédito 5.000,00 €", roles: [["4200.00", "available_credit"], ["5000.00", "credit_limit"]] },
];

const OTHERS: Case[] = [
  { name: "deposit: current over available and pending", kind: "deposit", balance: "1234.56", owed: false,
    text: "Chase checking ••1234\nAvailable balance $1,150.00\nPending $84.56\nCurrent balance $1,234.56",
    roles: [["1150.00", "available_balance"], ["84.56", "pending"], ["1234.56", "current_balance"]] },
  { name: "deposit: only available is shown, proposed for review", kind: "deposit", balance: "1150.00", owed: false,
    text: "Chase savings\nAvailable now $1,150.00", roles: [["1150.00", "available_balance"]] },
  { name: "card: statement balance and minimum payment", kind: "credit_card", balance: "640.00", owed: true,
    text: "Capital One credit card\nStatement balance $640.00\nMinimum payment due $35.00", roles: [["640.00", "statement_balance"], ["35.00", "minimum_payment"]] },
  { name: "investment: market value", kind: "investment", balance: "25300.10", owed: false,
    text: "Brokerage account …5678\nMarket value $25,300.10\nCash available $1,000.00", roles: [["25300.10", "market_value"]] },
  { name: "loan: outstanding principal", kind: "loan", balance: "182000.00", owed: true,
    text: "Home mortgage\nPrincipal balance $182,000.00\nInterest rate 6.25%", roles: [["182000.00", "outstanding_debt"]] },
  { name: "zh-CN 储蓄: 余额 with 可用余额", kind: "deposit", balance: "12000.00", owed: false,
    text: "中国银行 储蓄卡\n账户余额 12,000.00元\n可用余额 11,500.00元", roles: [["12000.00", "current_balance"], ["11500.00", "available_balance"]] },
  { name: "ja 普通預金: 残高 and お引出可能額", kind: "deposit", balance: "250000", owed: false,
    text: "みずほ銀行 普通預金\n残高 ¥250,000\nお引出可能額 ¥240,000", roles: [["250000.00", "current_balance"], ["240000.00", "available_balance"]] },
];

const display = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

describe("account screenshot roles and balance", () => {
  for (const c of [...CONFUSIONS, ...OTHERS]) {
    it(c.name, () => {
      const reading = readAccountScreenshot(c.text);
      expect(reading.kind).toBe(c.kind);
      for (const [amount, role] of c.roles) {
        const found = reading.amounts.filter((item) => display(item.minor) === amount);
        expect(found.map((item) => item.role), amount).toContain(role);
      }
      expect(screenshotBalanceText(reading)).toBe(c.balance);
      if (c.owed !== undefined) expect(reading.balance?.owed).toBe(c.owed);
      // The two confusions: the proposed balance is never a limit or available credit, in any case.
      if (reading.balance) {
        expect(NEVER_BALANCE.has(reading.balance.role)).toBe(false);
        const limits = reading.amounts.filter((item) => item.role === "credit_limit" || item.role === "available_credit").map((item) => item.minor);
        const own = reading.amounts.filter((item) => item.role === reading.balance!.role).map((item) => item.minor);
        if (!own.some((value) => limits.includes(value))) expect(limits).not.toContain(reading.balance.minor);
      }
    });
  }
});

describe("account screenshot validation", () => {
  it("the screen's own arithmetic: balance + available = limit, otherwise review", () => {
    expect(readAccountScreenshot("Credit card\nCredit limit $5,000.00\nAvailable credit $4,200.00\nCurrent balance $800.00").balance?.check.status).toBe("ok");
    const off = readAccountScreenshot("Credit card\nCredit limit $5,000.00\nAvailable credit $4,000.00\nCurrent balance $800.00").balance!;
    expect(off.check).toEqual({ status: "needs_review", reasons: ["limit_mismatch"] });
  });
  it("forms that cannot show a reason get the current balance only, printed as on screen", () => {
    const statement = readAccountScreenshot("Visa credit card\nCredit limit $1,000\nStatement balance $80");
    expect(screenshotBalanceText(statement)).toBe("80");
    expect(screenshotBalanceText(statement, { currentOnly: true })).toBe("");
    expect(screenshotBalanceText(readAccountScreenshot("Auto loan\nCurrent balance $9,000"), { currentOnly: true })).toBe("9000");
  });
  it("statement and available figures are proposed only for review", () => {
    expect(readAccountScreenshot("Visa credit card\nStatement balance $640.00").balance?.check.reasons).toContain("statement_not_current");
    expect(readAccountScreenshot("Chase savings\nAvailable now $1,150.00").balance?.check.reasons).toContain("available_not_current");
  });
  it("yen with decimals is invalid; a lone 4.200 is ambiguous", () => {
    const yen = readAccountScreenshot("クレジットカード\nご利用残高 ¥80,000.50");
    expect(yen.amounts[0].check.status).toBe("invalid");
    expect(yen.balance).toBeNull();
    expect(readAccountScreenshot("Santander cuenta corriente\nSaldo actual 4.200 €").amounts[0].check.reasons).toContain("decimal_ambiguous");
  });
  it("OCR confidence is only a hint to look, never proof", () => {
    const low = readAccountScreenshot([{ text: "Chase checking", confidence: 0.99 }, { text: "Current balance $1,234.56", confidence: 0.4 }]);
    expect(low.balance?.check).toEqual({ status: "needs_review", reasons: ["low_ocr_confidence"] });
    const high = readAccountScreenshot([{ text: "Chase credit card", confidence: 1 }, { text: "Credit limit $5,000.00", confidence: 1 }]);
    expect(high.balance).toBeNull();
  });
  it("masks identifiers and drops full account numbers", () => {
    const reading = readAccountScreenshot("Chase checking\nAccount 4111 1111 1111 1234\nCurrent balance $10.00");
    expect(reading.identifiers).toEqual([{ last4: "1234", masked: "•••• 1234" }]);
    expect(reading.notes).toContain("full_number_seen");
    expect(JSON.stringify(reading)).not.toContain("4111");
  });
  it("a combined overview of several accounts proposes nothing", () => {
    expect(readAccountScreenshot("Checking ••1111 $100.00\nSavings ••2222 $200.00").balance).toBeNull();
  });
  it("an unlabelled amount is never a balance", () => {
    const reading = readAccountScreenshot("Chase checking\n$1,234.56");
    expect(reading.amounts[0].role).toBe("unknown");
    expect(reading.balance).toBeNull();
  });
});
