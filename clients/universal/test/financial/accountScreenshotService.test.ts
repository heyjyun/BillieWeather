// The assistant's screenshot proposals: institution and type from the shared capture parser, the
// balance from the financial reader. A credit limit or available credit is never proposed as the
// balance, in any interface language. Synthetic screens only. Nothing here writes; the assistant's
// review and confirmation (AccountAssistant.tsx -> backend.createAccounts) are unchanged.
import { screenshotProposals } from "../../src/services/accountScreenshot";
import { proposeAccounts } from "../../../../public/account-capture.mjs";

const CASES: Array<[string, string, string]> = [
  // [screen, amount public/account-capture.mjs proposed before 2026-12-02 (kept for the record), amount proposed now]
  ["招商银行 信用卡\n可透支余额 ¥50,000.00", "50000.00", ""],
  ["招商银行 信用卡\n授信余额 50,000.00元", "50000.00", ""],
  ["招商銀行 信用卡\n信用餘額 50,000.00元", "50000.00", ""],
  ["Santander tarjeta de crédito\nCrédito: saldo actual 4.200,00 €", "4.20", "4200.00"],
  ["Chase credit card\nCurrent balance\n$800.00\nAvailable credit\n$4,200.00", "", "800.00"],
  ["Chase credit card\nCredit limit $5,000.00\nAvailable credit $4,200.00\nCurrent balance $800.00", "800.00", "800.00"],
  ["三菱UFJ銀行 クレジットカード\nご利用可能残高 ¥420,000\n現在残高 ¥80,000", "80000", "80000.00"],
  ["국민은행 신용카드\n사용가능 잔액 4,200,000원\n현재 잔액 800,000원", "800000", "800000.00"],
];

describe("screenshotProposals", () => {
  for (const [screen, before, after] of CASES) {
    it(screen.split("\n").slice(1).join(" / "), () => {
      expect(before).not.toBeUndefined();
      // The website's parser (public/account-capture.mjs) and the apps now give the same answer.
      expect(proposeAccounts(screen, true)[0].amount).toBe(after);
      const { proposals } = screenshotProposals(screen);
      expect(proposals).toHaveLength(1);
      expect(proposals[0].type).toBe("credit_card");
      expect(proposals[0].amount).toBe(after);
    });
  }
  it("keeps the currency the screen shows and the masked last four digits", () => {
    const { proposals } = screenshotProposals("Chase credit card ending in 1234\nCredit limit $5,000.00\nCurrent balance USD 800.00");
    expect(proposals[0]).toMatchObject({ institution: "Chase", last4: "1234", amount: "800.00", currency: "USD" });
  });
});
