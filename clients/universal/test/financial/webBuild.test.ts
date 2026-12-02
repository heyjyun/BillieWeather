// public/account-screenshot.mjs is generated from finance-core; the committed copy must match the source.
// If this fails: node packages/finance-core/scripts/build-web.mjs (from the repository root).
import { readFileSync } from "node:fs";
// @ts-expect-error plain ESM build script without types
import { buildWeb, OUTPUT } from "../../../../packages/finance-core/scripts/build-web.mjs";

it("public/account-screenshot.mjs is up to date", async () => {
  expect(readFileSync(OUTPUT, "utf8")).toBe(await buildWeb());
});
