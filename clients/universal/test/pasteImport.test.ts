// Paste (Financial Data Hub, spec §7): pasted rows go through the exact same universal import
// pipeline as an uploaded file. Against the real SQLite migrations (sql.js), like universalImport.test.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ImportPipelineError } from "@billie/finance-core";
import { commitDraft, importContext } from "../src/services/universalImport";
import { createPastedDraft } from "../src/services/pasteImport";
import { FIXTURES, newStore } from "./helpers";

const statementText = readFileSync(join(FIXTURES, "statements", "basic-amount.csv"), "utf8");

describe("paste — the same universal import pipeline, fed pasted text instead of a file", () => {
  it("previews pasted spreadsheet rows exactly as it would the same file, then commits atomically", async () => {
    const { store } = await newStore();
    const context = await importContext(store);
    const draft = await createPastedDraft(statementText, context, "USD");
    expect(draft.filename).toBe("pasted-rows.csv");
    expect(draft.summary).toMatchObject({ total: 9, valid: 9, undecided: 0 });
    expect(await store.transactions()).toEqual([]); // nothing is written by previewing
    const result = await commitDraft(store, draft, context);
    expect(result).toMatchObject({ transactions: 9 });
    expect((await store.transactions()).length).toBe(9);
  });

  it("never invents a value: an unresolved amount or date stays unresolved rather than being guessed", async () => {
    const { store } = await newStore();
    const context = await importContext(store);
    const draft = await createPastedDraft("Date,Description,Amount\n2026-01-01,Coffee,\n", context, "USD");
    const row = draft.rows[0];
    expect(row.amountMinor).toBeNull();
    expect(row.status).not.toBe("valid");
  });

  it("refuses text that is not recognizable as rows, the same way an unsupported file is refused", async () => {
    const { store } = await newStore();
    const context = await importContext(store);
    await expect(createPastedDraft("", context, "USD")).rejects.toThrow(ImportPipelineError);
  });

  it("refuses pasting the exact same rows twice, the same way a duplicate file is refused", async () => {
    const { store } = await newStore();
    const context = await importContext(store);
    const first = await createPastedDraft(statementText, context, "USD");
    await commitDraft(store, first, context);
    const retried = await importContext(store);
    await expect(createPastedDraft(statementText, retried, "USD")).rejects.toThrow(ImportPipelineError);
  });
});
