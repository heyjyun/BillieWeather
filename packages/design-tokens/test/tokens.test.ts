import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { color, contrastPairs, contrastRatio, renderCss, type ThemeName } from "../src/tokens";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

// Machado, Oliveira & Fernandes (2009) CVD transforms (severity 1.0, linear RGB) and OKLab ΔE ×100, the same
// method as the dataviz palette validator. Adjacent categorical series must stay ≥ 8 apart for protan and deutan.
const MACHADO = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
} as const;
const linear = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const oklab = ([r, g, b]: number[]) => {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const simulate = (hex: string, kind: keyof typeof MACHADO) =>
  MACHADO[kind].map((row) => Math.min(1, Math.max(0, row.reduce((sum, k, i) => sum + k * linear(hex)[i], 0))));
const cvdDeltaE = (a: string, b: string, kind: keyof typeof MACHADO) => {
  const [x, y] = [oklab(simulate(a, kind)), oklab(simulate(b, kind))];
  return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};

describe("design tokens", () => {
  it("generated stylesheets match the token source (run `node packages/design-tokens/scripts/generate.ts`)", () => {
    const css = renderCss();
    expect(read("../dist/tokens.css")).toBe(css);
    expect(read("../../../public/billie-tokens.css")).toBe(css);
  });

  it("both themes define the same keys", () => {
    expect(Object.keys(color.dark).sort()).toEqual(Object.keys(color.light).sort());
  });

  for (const theme of ["light", "dark"] as ThemeName[]) {
    it(`${theme} theme meets the required WCAG contrast for every text pair`, () => {
      const failures = contrastPairs
        .map(({ fg, bg, min }) => ({ fg, bg, min, ratio: contrastRatio(color[theme][fg], color[theme][bg]) }))
        .filter(({ ratio, min }) => ratio < min)
        .map(({ fg, bg, min, ratio }) => `${fg} on ${bg}: ${ratio.toFixed(2)} < ${min}`);
      expect(failures).toEqual([]);
    });
  }

  for (const theme of ["light", "dark"] as ThemeName[]) {
    it(`${theme} chart series stay distinguishable for protan and deutan vision (adjacent ΔE ≥ 8)`, () => {
      const series = [0, 1, 2, 3, 4, 5, 6].map((i) => color[theme][`viz${i}` as "viz0"]);
      const failures = series.slice(1).flatMap((hex, i) =>
        (["protan", "deutan"] as const)
          .map((kind) => ({ kind, delta: cvdDeltaE(series[i], hex, kind) }))
          .filter(({ delta }) => delta < 8)
          .map(({ kind, delta }) => `viz${i}↔viz${i + 1} ${kind} ΔE ${delta.toFixed(1)}`),
      );
      expect(failures).toEqual([]);
    });
  }

  it("the website and the app consume the generated tokens instead of redefining the palette", () => {
    const layout = read("../../../app/views/layouts/billie.html.erb");
    expect(layout.indexOf("/billie-tokens.css")).toBeGreaterThan(-1);
    expect(layout.indexOf("/billie-tokens.css")).toBeLessThan(layout.indexOf('"/billie.css"'));
    expect(read("../../../clients/universal/src/styles.css")).toMatch(/@import ["'].*design-tokens\/dist\/tokens\.css["']/);
  });
});

describe("shared icons", () => {
  it("the website's icon helper draws the same paths as the shared icon set", async () => {
    const { icons } = await import("../src/tokens");
    const helper = read("../../../app/helpers/finance_helper.rb");
    for (const name of ["dashboard", "upload", "transactions", "forecast", "insights", "tag", "file", "settings", "lock", "sun"] as const) {
      expect(helper, name).toContain(`"${name}" => "${icons[name]}"`);
    }
  });

  it("every Feature Library icon exists in both icon sets with the same path", async () => {
    const { icons } = await import("../src/tokens");
    const helper = read("../../../app/helpers/finance_helper.rb");
    const catalog = JSON.parse(read("../../shared-types/schema/module-catalog.json")) as { modules: Array<{ icon: string }>; system_entries: Array<{ icon: string }> };
    const names = [...catalog.modules, ...catalog.system_entries].map((entry) => entry.icon).concat(["library", "link", "camera", "plus", "upload"]);
    for (const name of names) {
      const path = (icons as Record<string, string>)[name];
      expect(path, name).toBeTruthy();
      expect(helper, name).toContain(`"${name}" => "${path}"`);
    }
  });

  it("the vehicle glyphs (Fixed Assets vehicle types) exist in both icon sets with the same path", async () => {
    const { icons } = await import("../src/tokens");
    const helper = read("../../../app/helpers/finance_helper.rb");
    for (const name of ["car", "truck", "motorcycle", "boat"] as const) {
      expect(icons[name], name).toMatch(/^M[\d\s.MmLlHhVvCcSsAaZz,-]+$/);
      expect(helper, name).toContain(`"${name}" => "${icons[name]}"`);
    }
  });
});

describe("engine compatibility", () => {
  // The apps target Safari 15 (iOS, older macOS WebKit) and Chrome 105 (Windows WebView2) — see
  // clients/universal/vite.config.ts. color-mix() needs Safari 16.2 / Chrome 111, so translucent
  // colors are plain rgba tokens instead.
  it.each(["../../../public/billie.css", "../../../clients/universal/src/styles.css", "../dist/tokens.css"])("%s avoids CSS newer than the supported engines", (file) => {
    const css = read(file);
    expect(css).not.toMatch(/color-mix\(|oklch\(|@container|@layer|text-wrap:/);
  });
});
