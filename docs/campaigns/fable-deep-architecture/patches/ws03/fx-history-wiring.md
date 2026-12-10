# PWA-035: wiring the FX history backfill into the app (ready to apply)

Done and tested: the device keeps one rate sheet per day (`fxCache.ts` retention), the client API serves older
history in pages (`GET /api/client/v1/finance/fx?archive=1&before=DAY`), and `FxCache#backfill(fetchPage, cursor)`
walks it with a resumable cursor. Not done: the three edits below, because they are in files other sessions hold
(`webSync.ts`: the only reviewed place for a finance GET, see `test/privacy.test.ts`; `dataManifest.ts`: WS10).
Until they land, a device accumulates history from its first refresh on, but cannot value entries older than that.

1. `clients/universal/src/services/webSync.ts`, next to `fetchFx`:

   ```ts
   export const fetchFxHistory = (token: string, before: string) =>
     get<import("./fxCache").FxHistoryPage>("/fx?archive=1&before=" + encodeURIComponent(before), token);
   ```

2. `clients/universal/src/hooks/useFx.ts`, inside the `if (token && active)` block after the settings transaction
   (its own try/catch: a failed backfill must not mark the refresh as offline):

   ```ts
   try {
     const cursor = await store.ledger.setting("fx.history_before");
     const next = await cache.backfill(before => fetchFxHistory(token, before), cursor);
     if (next !== null && next !== cursor) await store.sql.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('fx.history_before',?)", [next]);
   } catch { /* resumes from the stored cursor at the next refresh */ }
   ```

   `""` means the website has nothing older. Four pages (256 days) per refresh; the endpoint allows 60 requests a
   minute per person.

3. `clients/universal/src/services/dataManifest.ts`: classify the new settings key like its siblings,
   `{ key: "fx.history_before", class: "book", content: false, note: "how far back fx_snapshots has been filled" }`.

Open point for whoever applies it: after the device was offline for more than 32 sheets, the regular batch no
longer touches the newest day held, which leaves a gap in the middle. Reset the cursor to the oldest day of the
received batch when that batch's oldest day is later than the newest day held before saving it.
