import { describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "../csv";
import { PRESETS, parseAmount, readRows, resolveCategory } from "../adapters";

describe("csv", () => {
  it("reads quotes, BOM, CRLF and embedded commas and newlines", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n"l1\nl2",3\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["l1\nl2", "3"]]);
    expect(parseCsv(toCsv([["a,b", 'q"', null]]))).toEqual([["a,b", 'q"', ""]]);
  });
});

describe("amounts", () => {
  it("parses common formats to signed minor units", () => {
    expect(parseAmount("-12.34", "major", "USD")).toBe(-1234);
    expect(parseAmount("(12.34)", "major", "USD")).toBe(-1234);
    expect(parseAmount("12.34-", "major", "USD")).toBe(-1234);
    expect(parseAmount("$1,234.50", "major", "USD")).toBe(123450);
    expect(parseAmount("1.234,56", "major", "EUR")).toBe(123456);
    expect(parseAmount("1500", "major", "JPY")).toBe(1500);
    expect(parseAmount("-1234", "minor", "USD")).toBe(-1234);
    expect(parseAmount("abc", "major", "USD")).toBeNull();
  });
});

describe("categories", () => {
  it("resolves keys, names, paths and localized names; leaves custom categories unresolved", () => {
    expect(resolveCategory("food.coffee")).toBe("food.coffee");
    expect(resolveCategory("Coffee & tea")).toBe("food.coffee");
    expect(resolveCategory("Food & dining › Groceries")).toBe("food.groceries");
    expect(resolveCategory("Uncategorized")).toBeNull();
    expect(resolveCategory("My weird bucket")).toBeNull();
    expect(resolveCategory("My weird bucket", { "my weird bucket": "shopping.hobbies" })).toBe("shopping.hobbies");
  });
});

const csv = [
  "description,amount_cents,currency,category,category_source,kind,normalized_merchant,institution,account_type,format",
  "STARBUCKS STORE #12 CARD 4111 1111 1111 1111,-575,USD,food.coffee,user,expense,starbucks,Bank A,credit_card,csv",
  "SHELL OIL 57444219803,-4000,USD,transport.fuel,rule,expense,,Bank A,credit_card,csv",
  "ZELLE TO ALEX RIVERA,-2000,USD,Custom thing,manual,transfer,,Bank B,checking,pdf",
  ",-1,USD,food,user,expense,,,,",
].join("\n");

describe("readRows", () => {
  const { rows, skipped } = readRows(csv, { mapping: PRESETS["billie-sqlite"] });
  it("sanitizes before anything else and skips empty descriptions", () => {
    expect(skipped).toBe(1);
    expect(rows).toHaveLength(3);
    expect(rows[0].tagged).toBe("STARBUCKS STORE #12 CARD [CARD]");
    expect(JSON.stringify(rows)).not.toMatch(/4111|ALEX|RIVERA|57444219803/);
  });
  it("keeps only user and manual categories as ground truth", () => {
    expect(rows.map((row) => row.labelStatus)).toEqual(["truth", "unlabeled", "unmapped"]);
    expect(rows[1].labelKey).toBeNull();
    expect(rows[1].labelRaw).toBe("");
    expect(rows[0].labelKey).toBe("food.coffee");
    expect(readRows(csv, { mapping: PRESETS["billie-sqlite"], truthSources: ["user"] }).rows.map((row) => row.labelStatus)).toEqual(["truth", "unlabeled", "unlabeled"]);
  });
  it("records institution and format, with defaults for missing columns", () => {
    expect(rows.map((row) => [row.institution, row.format])).toEqual([["Bank A", "csv"], ["Bank A", "csv"], ["Bank B", "pdf"]]);
    const bare = readRows("Description,Amount\nCOFFEE,-3.50", { mapping: { description: "Description", amount: "Amount", defaults: { institution: "X", format: "pdf" } } });
    expect(bare.rows[0]).toMatchObject({ institution: "X", format: "pdf", amountMinor: -350, labelStatus: "unlabeled", labelSource: "unknown" });
  });
  it("supports debit/credit columns and reports missing columns", () => {
    const split = readRows("d,out,in\nCOFFEE,3.50,\nPAY,,100", { mapping: { description: "d", debit: "out", credit: "in" } });
    expect(split.rows.map((row) => row.amountMinor)).toEqual([-350, 10000]);
    expect(readRows("a,b\n1,2", { mapping: { description: "description", amount: "amount" } }).missingColumns.length).toBeGreaterThan(0);
  });
  it("the app export has no provenance: unlabeled unless the owner says its categories were reviewed", () => {
    const exported = "Date,Account,Merchant,Description,Category,Amount,Currency\n2026-01-02,Checking,Starbucks,STARBUCKS #1,Coffee & tea,-5.75,USD";
    expect(readRows(exported, { mapping: PRESETS["billie-export"] }).rows[0].labelStatus).toBe("unlabeled");
    const reviewed = readRows(exported, { mapping: { ...PRESETS["billie-export"], defaults: { categorySource: "user" } } }).rows[0];
    expect(reviewed).toMatchObject({ labelStatus: "truth", labelKey: "food.coffee", institution: "Checking" });
  });
});
