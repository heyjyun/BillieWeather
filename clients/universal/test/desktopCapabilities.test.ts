// The platform capability matrix (packages/billie-commands/schema/platforms.json) must match what the desktop really
// executes: an operation registered on the server is never advertised as executable on the desktop unless the desktop
// command bar maps it to a local action (src/commands/desktopController.ts) or the Accounts assistant runs it on its
// local ledger (src/accounts/localBackend.ts). Source-level check: no app bundle, no network.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import platforms from "../../../packages/billie-commands/schema/platforms.json";
import { DESKTOP_SURFACES, executable, moduleWrites, OPERATIONS } from "@billie/commands";

const src = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");

describe("desktop capability matrix", () => {
  const desktop = platforms.desktop.operations as Record<string, { surface: string; local: string }>;

  it("lists exactly the server intents the desktop command bar maps to local actions", () => {
    const controller = src("src/commands/desktopController.ts");
    const body = controller.slice(controller.indexOf("const fromServer"), controller.indexOf("return {", controller.indexOf("const fromServer")));
    const mapped = [...body.matchAll(/case "([a-z_]+\.[a-z_]+)":/g)].map((m) => m[1]).sort();
    const listed = Object.entries(desktop).filter(([, spec]) => spec.surface === "command_bar").map(([id]) => id).sort();
    expect(listed).toEqual(mapped);
  });

  it("each command-bar entry names the local action the controller actually uses", () => {
    const controller = src("src/commands/desktopController.ts");
    for (const [id, spec] of Object.entries(desktop)) if (spec.surface === "command_bar") expect(controller, id).toContain(`"${spec.local}"`);
  });

  it("the Accounts assistant entries are actions its local backend runs", () => {
    const local = src("src/accounts/localBackend.ts");
    expect(local).toContain("createAccounts");
    for (const [id, spec] of Object.entries(desktop)) {
      if (spec.surface !== "accounts_assistant" || spec.local === "localBackend.createAccounts") continue;
      expect(local + src("src/accounts/assistantModel.ts") + src("src/accounts/AccountAssistant.tsx"), id).toContain(spec.local);
    }
  });

  it("server-only operations are not advertised on the desktop", () => {
    for (const id of ["budget.create", "budget.update", "recurring.create", "transaction.delete", "transfer.create", "forecast.run", "fixed_asset.query", "net_worth.query"]) {
      if (OPERATIONS.some((op) => op.id === id)) expect(executable(id, "desktop"), id).toBe(false);
    }
    expect(moduleWrites("budgets", "desktop")).toEqual([]);
    expect(moduleWrites("budgets", "web").length).toBeGreaterThan(0);
    expect(executable("transaction.create", "desktop")).toBe(true);
    expect(DESKTOP_SURFACES["account.create_batch"]).toBe("accounts_assistant");
  });

  it("every desktop entry is a registered operation or plan-level entity", () => {
    const known = new Set(OPERATIONS.map((op) => op.id));
    for (const id of Object.keys(desktop)) expect(known.has(id), id).toBe(true);
  });
});
