import { describe, expect, it } from "vitest";
import { shadowSafetyAllowed } from "../src/services/ocr/shadowSafety";

describe("shadowSafetyAllowed", () => {
  it("is on in the Vite dev server", () => expect(shadowSafetyAllowed({ DEV: true })).toBe(true));
  it("is on in the Dev variant release build, where DEV is false", () => expect(shadowSafetyAllowed({ DEV: false, VITE_BILLIE_DEVELOPER_AI: "1" })).toBe(true));
  it("is off in Stable (flag blanked) and in the public Web build (flag unset)", () => {
    expect(shadowSafetyAllowed({ DEV: false, VITE_BILLIE_DEVELOPER_AI: "" })).toBe(false);
    expect(shadowSafetyAllowed({ DEV: false })).toBe(false);
    expect(shadowSafetyAllowed({})).toBe(false);
  });
  it("accepts only the exact values", () => {
    expect(shadowSafetyAllowed({ DEV: "true", VITE_BILLIE_DEVELOPER_AI: "true" })).toBe(false);
    expect(shadowSafetyAllowed({ DEV: false, VITE_BILLIE_DEVELOPER_AI: "0" })).toBe(false);
  });
});
