// Dev builds can never be the shipped (Stable) app (scripts/tauri.mjs, src-tauri/src/variant.rs).
// There are two app versions: Stable (com.billieweather.client) and Dev (com.billieweather.client.dev).
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error plain JS build script
import { assertReleaseOrigins, assertStableBuild, assertVariantOrigins, buildVariant, developmentHost, developmentIdentity } from "../scripts/tauri.mjs";

const ROOT = join(__dirname, "..");
const base = JSON.parse(readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf8"));

describe("Dev and Stable build variants", () => {
  it("gives desktop:dev its own identity, so it never opens the shipped app's ledgers", () => {
    expect(developmentIdentity("dev").identifier).toBe("com.billieweather.client.dev");
    expect(developmentIdentity("build")).toEqual({});
    expect(base.identifier).toBe("com.billieweather.client");
  });

  it("builds the installed Dev app under the Dev identity, against local servers only", () => {
    expect(developmentIdentity("build", "dev")).toMatchObject({ identifier: "com.billieweather.client.dev", productName: "BillieWeather Dev" });
    expect(developmentIdentity("build", "stable")).toEqual({});
    expect(buildVariant(undefined)).toBe("stable");
    expect(buildVariant(undefined, "dev")).toBe("dev");
    expect(buildVariant("stable", "dev")).toBe("dev");
    expect(() => buildVariant("prod")).toThrow(/BILLIE_VARIANT/);
    expect(() => buildVariant("qa")).toThrow(/BILLIE_VARIANT/);
    const local = { BILLIE_API_URL: "http://localhost:3000", BILLIE_IDENTITY_URL: "http://localhost:8100" };
    expect(() => assertVariantOrigins("dev", local)).not.toThrow();
    expect(() => assertVariantOrigins("dev", { ...local, BILLIE_API_URL: "https://web-68wd.onrender.com" })).toThrow(/non-local/);
    expect(() => assertVariantOrigins("stable", { ...local, BILLIE_API_URL: "https://web-68wd.onrender.com" })).not.toThrow();
    expect(() => assertReleaseOrigins("build", local)).toThrow(/Refusing/);
  });

  // Stable 0.9.0 build 179 (2026-11-28) was built outside ops/release-build.sh with localhost servers.
  it("refuses every Stable build that is not a release against public https servers", () => {
    const prod = { BILLIE_API_URL: "https://web-68wd.onrender.com", BILLIE_IDENTITY_URL: "https://billieweather-identity-api.onrender.com" };
    const release = { BILLIE_RELEASE_BUILD: "1" };
    expect(() => assertStableBuild("stable", "build", prod, release)).not.toThrow();
    expect(() => assertStableBuild("stable", "build", prod, {})).toThrow(/release-build\.sh/);
    expect(() => assertStableBuild("stable", "build", prod, { ...release, BILLIE_ALLOW_LOCAL_SERVERS: "1" })).toThrow(/removed/);
    for (const bad of ["http://localhost:3000", "https://localhost:3000", "https://127.0.0.1", "https://[::1]:8100", "https://192.168.1.5",
      "https://macmini.local", "https://mini.tail1234.ts.net", "https://billie-dev.onrender.com", "https://staging.example.org", "http://web-68wd.onrender.com"]) {
      expect(() => assertStableBuild("stable", "build", { ...prod, BILLIE_IDENTITY_URL: bad }, release), bad).toThrow(/Refusing to build BillieWeather Stable/);
    }
    expect(() => assertStableBuild("dev", "build", { BILLIE_API_URL: "http://localhost:3000" }, {})).not.toThrow();
    expect(() => assertStableBuild("stable", "dev", { BILLIE_API_URL: "http://localhost:3000" }, {})).not.toThrow();
    expect(developmentHost("web-68wd.onrender.com")).toBe(false);
    expect(developmentHost("ep-old-surf-be0dnct5.c-9.us-east-2.aws.neon.tech")).toBe(true);
  });

  it("has no QA build script or QA identifier left", () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts as Record<string, string>;
    expect(Object.values(scripts).some((command) => command.includes("qa.mjs"))).toBe(false);
    expect(readFileSync(join(ROOT, "src-tauri/src/variant.rs"), "utf8")).not.toMatch(/is_qa|\.qa"/);
  });
});
