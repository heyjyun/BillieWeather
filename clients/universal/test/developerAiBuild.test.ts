// Build gating for developer-only AI Connections (scripts/tauri.mjs): only the Dev app gets the Cargo
// feature `developer-ai` and VITE_BILLIE_DEVELOPER_AI=1.
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error plain JS build script
import { assertNoDeveloperAi, buildVariant, developerAi } from "../scripts/tauri.mjs";

it("enables developer AI for the Dev app (dev command and BILLIE_VARIANT=dev builds) only", () => {
  expect(developerAi(buildVariant(undefined, "dev"))).toEqual({ args: ["--features", "developer-ai"], env: { VITE_BILLIE_DEVELOPER_AI: "1" } });
  expect(developerAi(buildVariant("dev", "build"))).toEqual({ args: ["--features", "developer-ai"], env: { VITE_BILLIE_DEVELOPER_AI: "1" } });
  expect(developerAi(buildVariant(undefined, "build"))).toEqual({ args: [], env: { VITE_BILLIE_DEVELOPER_AI: "" } });
  expect(developerAi(buildVariant("stable", "build")).env.VITE_BILLIE_DEVELOPER_AI).toBe("");
});

it("refuses a Stable build that names the feature by hand", () => {
  for (const args of [["--features", "developer-ai"], ["-f", "developer-ai"], ["--features=developer-ai"], ["--all-features"], ["--bundles", "app", "--features", "x,developer-ai"]]) {
    expect(() => assertNoDeveloperAi("stable", args)).toThrow(/developer-ai/);
  }
  expect(() => assertNoDeveloperAi("stable", ["--bundles", "app"])).not.toThrow();
  expect(() => assertNoDeveloperAi("dev", ["--features", "developer-ai"])).not.toThrow();
});

it("keeps the feature off by default in Cargo", () => {
  const cargo = readFileSync(join(__dirname, "../src-tauri/Cargo.toml"), "utf8");
  expect(cargo).toMatch(/^default = \[\]$/m);
  expect(cargo).toMatch(/^developer-ai = \[/m);
  for (const dep of ["reqwest", "aws-lc-rs"]) expect(cargo).toMatch(new RegExp(`^${dep} = .*optional = true`, "m"));
});
