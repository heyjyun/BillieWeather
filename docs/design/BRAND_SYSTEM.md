# BillieWeather brand and visual design system

Status: **owner-approved 2026-12-01**: "Sunny Studio × Colorful Intelligence". This document is the final
visual authority for every BillieWeather surface: the public website, the Rails WebApp, the universal client
(macOS, Windows, iOS, Android, browser preview), and transactional email. It covers appearance only. It never
overrides authentication, financial calculations, data integrity, privacy, or release controls.

Source of truth for values: [`packages/design-tokens/src/tokens.ts`](../../packages/design-tokens/src/tokens.ts).
The generated files (`packages/design-tokens/dist/tokens.css`, `public/billie-tokens.css`) are rebuilt with
`node packages/design-tokens/scripts/generate.ts` and never edited by hand.

## 1. Identity

Warm, optimistic, intelligent; modern and approachable; colorful without noise; serious enough for money.

- **Public website**: expressive. Pastel module tiles and bento compositions create rhythm.
- **Financial workspace**: restrained. Neutral surfaces carry the content, and pastels appear only on a few
  summary cards and as icon accents.
- **Not**: a blue banking product, a pink app, or a monochrome yellow app. The legacy pink brand (`#E458A3`,
  `#C2357F`, `#D461A0`) and the plum sidebar (`#2C1938`) are retired.

## 2. Brand mark

| Element | Value |
| --- | --- |
| Tile | Sunshine Yellow `#F7D34D`, rounded square (rx 230/1024 ≈ 22%) |
| Glyph | simple outlined sun: circle r 4.5 plus 8 rays, stroke `#202020`, round caps, on a 24 grid |
| Wordmark | "BillieWeather", system sans, bold: `#202020` in light mode, `#F3F3F3` in dark mode |

The tile and glyph stay identical in both themes. Only the wordmark color changes.

| Asset | File |
| --- | --- |
| Master vector | `clients/universal/src-tauri/icons/source.svg` |
| App icon copies | `clients/universal/public/icon.svg`, `public/icon.svg` (Rails), `site/dist/assets/icon.svg` (copied by `site/build.mjs`) |
| Android adaptive foreground | `clients/universal/src-tauri/icons/android-foreground.svg` (the sun alone; the launcher draws the yellow background and its own mask) |
| Email brand mark | `clients/universal/src-tauri/icons/email-mark.svg` → `public/email/billie-mark-v1.png` (56 px) |
| All rasters: platform icons (macOS `.icns`, Windows `.ico`/Square*Logo, iOS AppIcon, Android mipmaps and `ic_launcher_background.xml`), web favicons, apple-touch icons, the email mark | `node clients/universal/scripts/generate-icons.mjs`. It writes the `primary` token into `icons/icon-manifest.json` (`bg_color`), runs `tauri icon` on that manifest, copies the web icons and renders the PNGs with `rsvg-convert`. No manual step follows; `clients/universal/test/brandIcons.test.ts` checks the outputs against the token |
| Inline marks | `app/views/shared/_billie_brand_mark.html.erb`, `clients/universal/src/components/BrandMark.tsx` (glyph `currentColor`; the `.bw-brand-mark` tile is `--bw-color-primary` with `--bw-color-text-on-primary`) |
| Email | the static brand-mark PNG (`https://billieweather.com/email/billie-mark-v1.png`, 28 px slot, `alt=""`) on a 28 px yellow tile; when images are blocked the yellow tile remains. Rules in TRANSACTIONAL_EMAIL.md |

## 3. Canonical palette

| Color | HEX | Role |
| --- | --- | --- |
| Sunshine Yellow | `#F7D34D` | brand recognition and primary actions (`primary`, `brandSun`) |
| Sage Green | `#A8C8B4` | financial wellness, transactions (`brandSage`) |
| Sky Blue | `#A9C9EC` | accounts, assets, liquidity, forecasts (`brandSky`) |
| Lavender | `#C8BCE8` | AI intelligence (`brandLavender`) |
| Soft Peach | `#F0C1A6` | spending, budgets, recurring (`brandPeach`) |
| Warm Sand | `#D4C4AE` | fixed assets, supporting surfaces (`brandSand`) |
| Soft Indigo | `#A7B8DD` | reports, analytics (`brandIndigo`) |

There is exactly **one** yellow token family (`primary*`). The registration agent's `public/billie-auth.css`
and both mailers use it. Do not add another yellow.

## 4. Token architecture

Three groups that never stand in for one another:

1. **Brand**: `primary`, `primary-hover`, `primary-pressed`, `text-on-primary`, `primary-subtle`,
   `primary-subtle-text`, `link`, `link-hover`, and the raw `brand-*` palette.
2. **Functional modules**: `mod-{wellness,accounts,ai,spending,assets,reports}-{surface,text,icon}`.
   These are decorative. A sage card does not mean "good", a peach card does not mean "over budget", and a
   lavender card does not mean "risk".
3. **Financial semantics**: `positive`, `negative`, `warning`, `info`, and `neutral` (transfers), each with
   `*-text` and `*-soft` (plus `*-border` where used). Always pair them with a sign, label, or icon.

Compatibility names (kept so that existing components never break):

| Legacy token | New meaning |
| --- | --- |
| `accent` | gold indicator ink for marks, active tabs, switch tracks, and focus outlines. ≥ 3:1 on every surface. Light `#8F6D00`, dark `#F7D34D` |
| `accent-strong`, `accent-hover` | link-strength gold text. Light `#765B08`/`#5C4605`, dark `#F7D34D`/`#FFE38A`. **Buttons use `primary`, not `accent-strong`** |
| `accent-soft`, `accent-soft-text` | = `primary-subtle`, `primary-subtle-text` |
| `sidebar*` | neutral navigation. White (light) or `#212327` (dark), with `sidebar-active` soft yellow and `sidebar-active-text` |
| `text-on-accent` | text on `accent-strong` fills (white in light, `#202020` in dark) |

## 5. Light and dark values

Neutral foundation (light → dark): bg `#F7F7F5` → `#1C1E21`; surface `#FFFFFF` → `#25282C`; raised `#FFFFFF` → `#2D3035`; muted `#F0F0ED` → `#303338`;
text `#202020` → `#F3F3F3`; secondary text `#666963` → `#A8ADB3`; border `#E4E5E0` → `#383C41`; strong
border `#CFD2CC` → `#4A4F55`. Primary `#F7D34D` with `#202020` text in both themes. Selected nav is
`#FFF3C5`/`#202020` in light and `#494127`/`#F7D34D` in dark.

Module surfaces and foregrounds are the owner's reference values (light `#E3EEE5/#335D43`, `#E3EDF9/#345D83`,
`#F0EAF9/#66518B`, `#F8E7D9/#80583E`, `#F0EAE0/#705D46`, `#E7EDF8/#455D89`; dark `#293D33/#B8DDC4`,
`#29394B/#B5D1F1`, `#342C43/#C8BCE8`, `#45352D/#F0C1A6`, `#3B352D/#D4C4AE`, `#2E3548/#A7B8DD`).

### Documented adjustments to the owner references (accessibility)

| Reference | Adjustment | Why |
| --- | --- | --- |
| Muted text `#858883` | kept as `text-subtle` (non-text marks only). All secondary **text** uses `#666963` | `#858883` is 3.6:1 on white, below WCAG AA 4.5:1 |
| Positive `#198754`, negative `#C43D48`, warning `#A66B12`, info `#376FA6`, neutral `#737B84` | kept for marks. Figures use darker `*-text` steps (`#157347`, `#B3343F`, `#8A570B`, `#2F6496`, `#5E656D`) | the references drop below 4.5:1 on their own soft fills |
| Yellow as indicator or text | not allowed on light surfaces (1.5:1). Indicators use gold `#8F6D00`, links `#765B08` | WCAG 1.4.3 / 1.4.11 |
| Module icons | mid-tone strokes (`#2F8A5C`, `#3F7FC4`, `#8467C8`, `#B8643A`, `#9E6224`, `#3E4F9A`; dark: pastel tints) | ≥ 3:1 on white and on the sidebar |

`packages/design-tokens/test/tokens.test.ts` enforces every pair listed in `contrastPairs` for both themes.

## 6. Where colors go

| Area | Treatment |
| --- | --- |
| Financial Overview | net worth on a sage tile, available cash on sky, spending on peach, AI insight on subtle lavender. Charts and lists stay neutral. Primary actions are yellow |
| AI Insight, Ask Billie | yellow assistant entry point (floating button, avatar) with dark icon. Neutral conversation surface. Lavender (`mod-ai-*`) only for AI-generated explanations and insights. Never an all-purple page |
| Transactions | neutral table, sage accents (icon, filters) |
| Accounts & Assets | sky accents |
| Fixed Assets | sand / earth accents |
| Budget, Recurring & Bills | peach accents. Over-budget or late states use `warning`/`negative` with a label, never peach alone |
| Reports, Cash-flow Forecast | sky (`viz-actual`, solid) for history, indigo (`viz-forecast`, dashed, with label) for projections, `viz-forecast-band` for ranges |
| Statements Import, Receipts Scan, Settings, Data Management | neutral. No decorative color |
| Sidebar | white (dark: charcoal). Inactive items use neutral text. The selected item gets the soft-yellow background and bold text. Each item's icon has a subtle module color. Settings stays pinned at the bottom |

## 7. Charts

Categorical order (light / dark), validated with the dataviz checker against the plot surface (lightness band,
chroma floor, contrast ≥ 3:1) and the color-vision target: every adjacent pair is ≥ ΔE 8 (OKLab ×100) under
protan and deutan simulation, enforced by `packages/design-tokens/test/tokens.test.ts`. The closest pair, viz3↔viz4,
is ΔE 9.0 (light) and 9.2 (dark); it was 7.7 / 8.0 before light viz4 moved `#B38600`→`#B58E05` and dark viz3
`#3E9E6E`→`#3D9872` on 2026-12-01. Color is still never alone: the spending bar keeps 2 px gaps, % labels and a legend,
and non-adjacent series are told apart by their legend and labels:

| Slot | Family | Light | Dark | Label on fill |
| --- | --- | --- | --- | --- |
| viz0 | sky | `#3F7FC4` | `#5B95D9` | black |
| viz1 | peach | `#D9774A` | `#DA7A4C` | black |
| viz2 | lavender | `#8467C8` | `#9580DA` | black |
| viz3 | sage | `#2F8A5C` | `#3D9872` | black |
| viz4 | sunshine | `#B58E05` | `#BB9018` | black |
| viz5 | indigo | `#3E4F9A` | `#7085CC` | white / black |
| viz6 | sand | `#9E6224` | `#C07F3A` | white / black |

`viz-income` = positive and `viz-expense` = peach (direction, not a judgment). Grid and axes are recessive
neutrals. User-defined category colors always win over the palette.

## 8. Type, spacing, shape

The system font stack (CJK-aware) is unchanged. Use tabular numerals for money. Radii: controls 6–8 px, cards 12 px,
feature modules 16 px (marketing tiles 16–20 px), and pills only for badges and eyebrows. Borders are 1 px
`border`. Shadows are minimal (`shadow-sm` on cards, `shadow-lg` only on floating dialogs and the marketing preview).

## 9. Accessibility rules

- Text ≥ 4.5:1 and UI marks ≥ 3:1 in both themes (tested).
- Yellow fills always carry `text-on-primary` (`#202020`, 11:1).
- Focus: 2 px `focus-ring` outline (gold `#765B08` light, yellow dark) plus `focus-halo` on inputs.
- Color is never the only signal. Financial status also carries a sign, label, or icon.
- Honor `prefers-reduced-motion`. Decorative motifs carry no information.

## 10. Agent coordination

Other sessions keep functional ownership of their features (Ask Billie, registration and email, fixed assets,
account sync). Visual normalization of their files happens only after they commit and release their claims
(`ops/main-commit.sh`). The reconciliation log is in `docs/design/VISUAL_RECONCILIATION.md`.
