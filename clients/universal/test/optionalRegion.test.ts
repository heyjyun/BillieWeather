// Country / Region is optional everywhere: sign-up accepts "Not set", and only an unknown code is refused.
import { describe, expect, it } from "vitest";
import { validateSignUp } from "../src/pages/Register";
import { MESSAGES } from "../src/i18n";

const base = { nickname: "Maple", email: "maple@example.org", password: "a unique passphrase", confirmation: "a unique passphrase" };

describe("optional Country / Region", () => {
  it("accepts an account with no region", () => {
    expect(validateSignUp({ ...base, region: "" })).toEqual({});
  });

  it("accepts listed regions, Global Citizen and Other", () => {
    for (const region of ["US", "JP", "XG", "XO"]) expect(validateSignUp({ ...base, region })).toEqual({});
  });

  it("still refuses a code that is not on the list", () => {
    expect(validateSignUp({ ...base, region: "ZZ" })).toEqual({ usage_region: ["inclusion"] });
  });

  it("labels the unset state in every language and no longer calls the region required", () => {
    for (const messages of Object.values(MESSAGES)) {
      expect(messages.register.regionNotSet).toBeTruthy();
      expect(messages.register.regionHelp).not.toMatch(/required|必填|必須|필수|obligatoria/i);
    }
  });
});
