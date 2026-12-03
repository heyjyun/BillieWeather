// Auto loans get the shared car glyph on the account icon (the website's Fixed Assets vehicle types use the same
// shared icons: packages/design-tokens icons.car/truck/motorcycle/boat).
import { describe, expect, it } from "vitest";
import { glyphFor } from "../src/accounts/InstitutionIcon";
import { icons } from "@billie/design-tokens";

describe("vehicle icons", () => {
  it("auto loans use the car glyph, mortgages the home, other loans the loan glyph", () => {
    expect(glyphFor("auto_loan")).toBe("car");
    expect(glyphFor("mortgage")).toBe("home");
    expect(glyphFor("personal_loan")).toBe("loan");
    expect(glyphFor("loan")).toBe("loan");
  });

  it("the shared icon set has the four vehicle glyphs", () => {
    for (const name of ["car", "truck", "motorcycle", "boat"] as const) expect(icons[name]).toMatch(/^M/);
  });
});
