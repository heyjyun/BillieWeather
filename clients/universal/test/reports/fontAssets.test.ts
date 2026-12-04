// The CJK font and its OFL licence on both platforms: the web loader fetches both lazily from the same
// public path (public/reports-studio/fonts/, written by scripts/build-reports.mjs), and every export path
// (buildExport, used by the General Report, Library, Builder and My Reports) hands the licence to the
// engine so a ZIP whose PDF embeds the font carries fonts/OFL.txt.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { studio } from "@billie/reporting";
import { unzipStored } from "../../../../packages/reporting/src/zip";
import { CJK_FONT_FILE, CJK_FONT_LICENSE_FILE, type LoadFont } from "../../src/reports/deps";
import { buildExport } from "../../src/reports/download";
import { webFontLoader } from "../../web/reports";
import { facts } from "./studioFixtures";

const fonts = join(__dirname, "../../../../packages/reporting/assets/fonts");

describe("Reports font assets", () => {
  it("the names agree with the bundled assets", () => {
    expect(existsSync(join(fonts, CJK_FONT_FILE))).toBe(true);
    expect(existsSync(join(fonts, CJK_FONT_LICENSE_FILE))).toBe(true);
  });

  it("web: font and licence are fetched once each from the font base, only when asked", async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith(".txt") ? new Response("SIL Open Font License") : new Response(new Uint8Array(2048))));
    const load = webFontLoader("/reports-studio/fonts/", fetchMock as unknown as typeof fetch);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await load("zh-CN")).byteLength).toBe(2048);
    await load("ja");
    expect(await load.license!()).toContain("Open Font License");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`/reports-studio/fonts/${CJK_FONT_FILE}`, `/reports-studio/fonts/${CJK_FONT_LICENSE_FILE}`]);
  });

  it("web: a failed fetch is retried on the next export", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(new Response(new Uint8Array(2048)));
    const load = webFontLoader("/f/", fetchMock as unknown as typeof fetch);
    await expect(load("ko")).rejects.toThrow("font_unavailable");
    expect((await load("ko")).byteLength).toBe(2048);
  });

  it("a ZIP whose PDF embeds the CJK font includes the licence from the platform loader", async () => {
    const font = new Uint8Array(readFileSync(join(fonts, CJK_FONT_FILE)));
    const license = readFileSync(join(fonts, CJK_FONT_LICENSE_FILE), "utf8");
    const loadFont: LoadFont = async () => font;
    loadFont.license = vi.fn(async () => license);
    const definition: studio.ReportDefinition = {
      schema: "billie-report/1", title: "家庭财务报告", period: { preset: "this_month" }, comparison: "none", currency: "base", filters: [],
      blocks: [{ id: "t1", type: "text", text: "说明" }],
    };
    const result = await studio.runReport(definition, facts(), { today: "2026-12-03" });
    const file = await buildExport({ definition, result, format: "zip", locale: "zh-CN", title: definition.title }, loadFont);
    const files = unzipStored(file.bytes);
    expect(new TextDecoder().decode(files.get("fonts/OFL.txt")!)).toContain("SIL Open Font License");
    expect(loadFont.license).toHaveBeenCalledTimes(1);
  }, 60_000);
});

describe("desktop font loader (bundled, no network)", () => {
  it("returns the bundled font bytes and licence from the app's own lazily loaded chunks", async () => {
    const { loadDesktopFont } = await import("../../src/pages/Reports");
    const bytes = await loadDesktopFont("ja");
    expect(Array.from(bytes.slice(0, 64))).toEqual(Array.from(readFileSync(join(fonts, CJK_FONT_FILE)).subarray(0, 64)));
    expect(bytes.byteLength).toBe(readFileSync(join(fonts, CJK_FONT_FILE)).byteLength);
    expect(await loadDesktopFont.license!()).toContain("SIL Open Font License");
  }, 60_000);
});
