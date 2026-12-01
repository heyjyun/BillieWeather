import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { color } from "../../../packages/design-tokens/src/tokens";

// scripts/generate-icons.mjs produces every brand raster from the vectors in src-tauri/icons. These checks keep the
// generated outputs tied to the design token, so no manual post-generation edit is ever needed.
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const text = (relative: string) => readFileSync(path(relative), "utf8");
const pngSize = (relative: string) => {
  const bytes = readFileSync(path(relative));
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

describe("brand icon pipeline", () => {
  it("drives tauri icon with the primary token as the background color", () => {
    const manifest = JSON.parse(text("../src-tauri/icons/icon-manifest.json"));
    expect(manifest).toMatchObject({ default: "source.svg", android_fg: "android-foreground.svg", bg_color: color.light.primary });
  });

  it("generates the Android adaptive background from the token", () => {
    const xml = text("../src-tauri/icons/android/values/ic_launcher_background.xml");
    expect(xml).toContain(`<color name="ic_launcher_background">${color.light.primary}</color>`);
    expect(text("../src-tauri/icons/android/mipmap-anydpi-v26/ic_launcher.xml")).toContain("@color/ic_launcher_background");
  });

  it("keeps the adaptive foreground to the sun alone so the launcher mask never crops a second tile", () => {
    const svg = text("../src-tauri/icons/android-foreground.svg");
    expect(svg).not.toMatch(/<rect\b/);
    expect(svg).toContain('stroke="#202020"');
    expect(pngSize("../src-tauri/icons/android/mipmap-xxxhdpi/ic_launcher_foreground.png")).toEqual([432, 432]);
  });

  it("ships the email brand mark at 2x of its 28 px slot", () => {
    expect(pngSize("../../../public/email/billie-mark-v1.png")).toEqual([56, 56]);
    const shared = JSON.parse(text("../../../docs/design/transactional-email-tokens.json"));
    expect(shared.brand_mark_url).toBe("https://billieweather.com/email/billie-mark-v1.png");
  });

  it("serves the master vector unchanged on the web", () => {
    const source = text("../src-tauri/icons/source.svg");
    expect(text("../public/icon.svg")).toBe(source);
    expect(text("../../../public/icon.svg")).toBe(source);
  });
});
