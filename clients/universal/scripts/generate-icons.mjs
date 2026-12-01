// Regenerates every BillieWeather brand raster from the master vectors in src-tauri/icons. No manual steps follow.
//   node clients/universal/scripts/generate-icons.mjs
//
// 1. Writes the design token `primary` (packages/design-tokens/src/tokens.ts) into icon-manifest.json as bg_color.
// 2. Runs `tauri icon` on that manifest: macOS, Windows, iOS and Android icons. The manifest's bg_color becomes
//    android/values/ic_launcher_background.xml, and the Android adaptive foreground is android-foreground.svg
//    (the sun alone), so the launcher mask never crops a tile inside a tile.
// 3. Copies the web icons (public/icon.svg, icon.png, favicon.ico, apple-touch icons) for Rails and the client.
// 4. Renders the email brand mark (email-mark.svg) to public/email/billie-mark-v1.png at 2x of its 28 px slot.
//
// Needs rsvg-convert (Homebrew librsvg). test/brandIcons.test.ts checks the outputs against the token.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { color } from "../../../packages/design-tokens/src/tokens.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const client = `${root}clients/universal/`;
const icons = `${client}src-tauri/icons/`;
const run = (cmd, args, cwd = client) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const svgToPng = (svg, out, size) => run("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", out, svg], root);

const manifestPath = `${icons}icon-manifest.json`;
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.bg_color = color.light.primary;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

run("npx", ["tauri", "icon", manifestPath, "-o", icons]);

for (const target of [`${root}public/icon.svg`, `${client}public/icon.svg`]) copyFileSync(`${icons}source.svg`, target);
copyFileSync(`${icons}icon.png`, `${root}public/icon.png`);
copyFileSync(`${icons}icon.ico`, `${root}public/favicon.ico`);
svgToPng(`${icons}source.svg`, `${root}public/apple-touch-icon.png`, 180);
copyFileSync(`${root}public/apple-touch-icon.png`, `${root}public/apple-touch-icon-precomposed.png`);

mkdirSync(`${root}public/email`, { recursive: true });
svgToPng(`${icons}email-mark.svg`, `${root}public/email/billie-mark-v1.png`, 56);

console.log(`brand icons regenerated; Android adaptive background ${manifest.bg_color}`);
