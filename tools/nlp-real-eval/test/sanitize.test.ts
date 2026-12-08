// Sanitizer tests. Every string here is invented.
import { describe, expect, it } from "vitest";
import { sanitize } from "../sanitize";

const t = (text: string) => sanitize(text).tagged;
const n = (text: string) => sanitize(text).neutral;

describe("sanitize: identifiers", () => {
  it("masks emails", () => {
    expect(t("RECEIPT jordan.example@example.com TARGET")).toBe("RECEIPT [EMAIL] TARGET");
    expect(n("RECEIPT jordan.example@example.com TARGET")).toBe("RECEIPT TARGET");
  });
  it("masks full card numbers, with or without separators", () => {
    expect(t("PURCHASE 4111 1111 1111 1111 ACME")).toBe("PURCHASE [CARD] ACME");
    expect(t("PURCHASE 4111-1111-1111-1111 ACME")).toBe("PURCHASE [CARD] ACME");
    expect(t("PURCHASE 4111111111111111 ACME")).toBe("PURCHASE [CARD] ACME");
    expect(t("AMEX 3782 822463 10005")).toContain("[CARD]");
  });
  it("keeps the last four only when the number is already masked", () => {
    expect(t("PAYMENT CARD XXXX-XXXX-XXXX-1234")).toBe("PAYMENT CARD [CARD ...1234]");
    expect(t("PAYMENT ************5678 THANKS")).toBe("PAYMENT [CARD ...5678] THANKS");
    expect(n("PAYMENT ************5678 THANKS")).toBe("PAYMENT 5678 THANKS");
    expect(t("CARD ending in 4321")).toBe("CARD ending in 4321");
  });
  it("masks labelled account numbers", () => {
    expect(t("ACCT 123456789 TRANSFER")).toBe("ACCT [ACCT] TRANSFER");
    expect(t("account number: 00123-456789")).toBe("account number: [ACCT]");
    expect(t("A/C 9876543210")).toBe("A/C [ACCT]");
  });
  it("masks phone numbers in common forms", () => {
    for (const phone of ["415-555-0134", "(415) 555-0134", "+1 415 555 0134", "415.555.0134", "+442071838750", "+86 138 0013 8000", "13800138000"]) {
      expect(t(`CALL ${phone} PIZZA`), phone).toBe("CALL [PHONE] PIZZA");
    }
  });
  it("masks long digit runs but keeps short store numbers and dates", () => {
    expect(t("SHELL OIL 57444219803 HOUSTON")).toBe("SHELL OIL [NUM] HOUSTON");
    expect(t("STARBUCKS STORE #1234 12/02")).toBe("STARBUCKS STORE #1234 12/02");
    expect(t("POS 2026-12-08 DELI")).toBe("POS 2026-12-08 DELI");
    expect(n("SHELL OIL 57444219803")).toBe("SHELL OIL 00000000000");
  });
  it("masks labelled references and processor codes", () => {
    expect(t("ZELLE CONF# H4F7A9C2B1D")).toContain("[REF]");
    expect(t("REF: AB12345 PAYMENT")).toBe("REF: [REF] PAYMENT");
    expect(t("AMZN MKTP US*2K4XY7ZQ0")).toBe("AMZN MKTP US*[REF]");
    expect(t("CHECK 104256")).toBe("CHECK [REF]");
    expect(t("ORDER ONLINE DELIVERY")).toBe("ORDER ONLINE DELIVERY");
  });
  it("is idempotent on its own output", () => {
    const once = t("ZELLE TO ALEX RIVERA CONF# H4F7A9C2B1D 415-555-0134");
    expect(t(once)).toBe(once);
  });
});

describe("sanitize: names in person-to-person lines", () => {
  it("masks a person after a P2P lead-in", () => {
    expect(t("ZELLE PAYMENT TO ALEX RIVERA")).toBe("ZELLE PAYMENT TO [NAME]");
    expect(t("Zelle payment from Jordan Lee")).toBe("Zelle payment from [NAME]");
    expect(t("VENMO PAYMENT SAM OKAFOR")).toBe("VENMO PAYMENT [NAME]");
    expect(t("Cash App payment to Riley Chen")).toBe("Cash App payment to [NAME]");
    expect(n("ZELLE PAYMENT TO ALEX RIVERA")).toBe("ZELLE PAYMENT TO");
  });
  it("does not mask transfers to the person's own accounts", () => {
    expect(t("ONLINE TRANSFER TO SAVINGS ACCOUNT")).toBe("ONLINE TRANSFER TO SAVINGS ACCOUNT");
    expect(t("TRANSFER FROM CHECKING")).toBe("TRANSFER FROM CHECKING");
    expect(t("PAYMENT TO CHASE CARD")).toBe("PAYMENT TO CHASE CARD");
  });
  it("does not mask the bare words from/to in ordinary text", () => {
    expect(t("REFUND FROM AMAZON")).toBe("REFUND FROM AMAZON");
    expect(t("TICKETS TO DISNEYLAND")).toBe("TICKETS TO DISNEYLAND");
  });
  it("keeps merchant names that follow a processor prefix", () => {
    expect(t("SQ *BLUE BOTTLE COFFEE 0821")).toBe("SQ *BLUE BOTTLE COFFEE 0821");
    expect(t("PAYPAL *SPOTIFY 4029357733")).toBe("PAYPAL *SPOTIFY [NUM]");
    expect(t("UBER *EATS HELP.UBER.COM")).toBe("UBER *EATS HELP.UBER.COM");
    expect(t("NIKE.COM 800123456")).toBe("NIKE.COM [NUM]");
  });
  it("masks titles with names", () => {
    expect(t("CHECK TO MR JOHN SMITH")).toContain("[NAME]");
    expect(t("MS JANE ROE REIMBURSEMENT")).toContain("[NAME]");
  });
});

describe("sanitize: Chinese text", () => {
  it("masks personal names after transfer words", () => {
    expect(t("转账给张伟")).toBe("转账给[NAME]");
    expect(t("微信转账-王芳")).toBe("微信转账-[NAME]");
    expect(t("收款人：李娜 备注")).toBe("收款人:[NAME] 备注");
    expect(t("红包-刘洋")).toBe("红包-[NAME]");
    expect(n("转账给张伟")).toBe("转账给");
  });
  it("masks honorific forms", () => {
    expect(t("张先生 报销")).toBe("[NAME] 报销");
    expect(t("李女士转入")).toBe("[NAME]转入");
  });
  it("keeps merchants and generic transfer targets", () => {
    for (const keep of ["支付宝-滴滴出行", "微信支付-美团外卖", "支付宝-肯德基", "转账给余额宝", "转账-银行卡", "信用卡还款", "京东商城", "基金定投 易方达沪深300"]) {
      expect(t(keep), keep).toBe(keep.replace(/\s+/g, " "));
    }
  });
  it("masks labelled references and accounts, keeps 尾号 last-4", () => {
    expect(t("淘宝 订单号20261208123456")).toBe("淘宝 订单号[REF]");
    expect(t("流水号：T20261208ABCD1234")).toBe("流水号:[REF]");
    expect(t("信用卡还款 卡号6222021234567890123")).toBe("信用卡还款 卡号[ACCT]");
    expect(t("转账 尾号1234")).toBe("转账 尾号1234");
    expect(t("账户 6222 0212 3456 7890")).toBe("账户 [ACCT]");
  });
  it("masks mainland mobile numbers and full-width digits", () => {
    expect(t("话费充值 13800138000")).toBe("话费充值 [PHONE]");
    expect(t("话费充值 １３８００１３８０００")).toBe("话费充值 [PHONE]");
  });
  it("leaves Japanese and Korean merchant text alone", () => {
    expect(t("ローソン 渋谷店")).toBe("ローソン 渋谷店");
    expect(t("스타벅스 강남점")).toBe("스타벅스 강남점");
  });
});

describe("sanitize: counts", () => {
  it("reports what it removed, never the values", () => {
    const out = sanitize("ZELLE TO ALEX RIVERA CONF# H4F7A9C2B1D jordan@example.com 415-555-0134");
    expect(out.counts).toEqual({ name: 1, reference: 1, email: 1, phone: 1 });
    expect(JSON.stringify(out.counts)).not.toMatch(/ALEX|jordan|415/);
  });
});
