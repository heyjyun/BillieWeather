# @billie/design-tokens

The single source of truth for BillieWeather's visual design, shared by every surface:

| Surface | How it consumes the tokens |
| --- | --- |
| Rails website (`app/views`, `public/billie.css`) | `public/billie-tokens.css`, linked before `billie.css` in `app/views/layouts/billie.html.erb` |
| Universal client: macOS, Windows, iOS, Android, browser preview (`clients/universal`) | `dist/tokens.css`, imported at the top of `src/styles.css`; TypeScript can `import { icons, color } from "@billie/design-tokens"` |

`src/tokens.ts` defines semantic colors for a light and a dark theme: page, surfaces, borders, text,
the Sunshine Yellow brand (`primary*`), functional module surfaces (`mod-*`), the neutral sidebar,
positive/negative/warning/info/neutral financial states, and the chart palette. It also defines, the type scale, spacing (4px grid), radii, shadows, layout sizes (sidebar, touch targets),
breakpoints, motion and the shared icon paths. Plain TypeScript, no dependencies.

## Changing a token

```sh
# edit packages/design-tokens/src/tokens.ts, then
node packages/design-tokens/scripts/generate.ts   # rewrites dist/tokens.css and public/billie-tokens.css
cd clients/universal && npx vitest run ../../packages/design-tokens
```

Never edit the generated CSS files. `test/tokens.test.ts` fails when:

- a generated file is out of date with `tokens.ts`;
- the light and dark themes define different keys;
- any text/background pair in `contrastPairs` falls below its WCAG minimum (4.5:1 for text, 3:1 for focus rings and indicators);
- the website or the app stops loading the generated tokens;
- the website's icon helper (`FinanceHelper#finance_icon`) draws a different path than `icons`.

## Using tokens in CSS

Custom properties are named `--bw-color-*`, `--bw-font-size-*`, `--bw-space-*`, `--bw-radius-*`,
`--bw-shadow-*`, plus `--bw-sidebar-width`, `--bw-tap-target`, etc. Use semantic colors, not raw hex:

- `primary` (#F7D34D, Sunshine Yellow) is the brand fill for primary buttons, Ask Billie and the logo tile.
  Always pair it with `text-on-primary` (#202020). Yellow is never used as text or as a thin mark on light surfaces.
- `link` is for text links. `accent` (gold) is for indicators, active tabs and switch tracks. `accent-strong`
  is a legacy name for link-strength text, not a button fill.
- `mod-{wellness,accounts,ai,spending,assets,reports}-{surface,text,icon}` are decorative module colors.
  They never stand in for financial status. The full spec is in `docs/design/BRAND_SYSTEM.md`.
- `positive-text` / `negative-text` are for money figures; `positive` / `negative` for chart marks.
  Never rely on color alone: amounts also carry a sign, badges a label or dot.
- `warning-*` marks rows that need review, uncertain data and stale results; `info-*` explains
  estimates and limitations (for example the forecast caveat).

## Engine compatibility

The apps target Safari 15 (iOS, older macOS WebKit) and Chrome 105 (Windows WebView2); see
`clients/universal/vite.config.ts`. Stick to CSS those engines support: no `color-mix()`, `oklch()`,
container queries or cascade layers. Translucent colors are plain `rgba` tokens (`accent-tint`,
`focus-halo`, `topbar-bg`, …). The token tests reject the unsupported features.

## Themes

The tokens follow the operating system (`prefers-color-scheme`). `<html data-theme="light">` or
`data-theme="dark"` forces one. The choice is stored per device only:

- website: `localStorage["billie.theme"]`, applied before first paint by `public/billie-theme.js`, chosen from the theme menu in the header;
- apps: the same key, set from **Settings → Appearance** (`clients/universal/src/services/theme.ts`).

Neither is sent to the server. The collapsed-sidebar choice is stored the same way (`billie.sidebar`).

## Loading and operation feedback

Rails and every Tauri target load the same stylesheet, `public/billie-interaction.css`. The six-language catalog and authentication deadlines live in `src/interaction.json`. Rails exposes the catalog under `billie.interaction`. React reads it through `useInteractionCopy()`.

| Interaction | Implementation |
| --- | --- |
| An operation with unknown duration | Use the three-dot indicator and a localized action label. The 1.35-second animation inherits the theme. Reduced motion leaves three stationary dots. |
| A form or button | In React, claim the operation with `useOperation().begin(key)` before the first await, release it in `finally`, and render `AsyncButton`. Idle and pending faces share a grid cell so the button reserves enough space in either language state. Use the form submit handler for keyboard and pointer activation. |
| Rails navigation forms | Set `data: {feedback_label: t("billie.interaction.save")}` on the submitter. Normal forms remain usable with JavaScript disabled. The shared listener respects canceled submissions and resets on history restoration. |
| Forms with their own JavaScript | Use `prepare`, `setPending`, and the same operation labels from `public/interaction-dom.mjs`. The handler that owns the request also owns its synchronous lock and releases it at settlement. |
| Known work | Use a labeled native progress element backed by observed counts or bytes. The importer counts completed input files. Report downloads use the server's content length when the decoded byte count is comparable. |
| Results | Place `InlineFeedback` or the equivalent web markup near the control. Use an alert for failure and a status region for routine success. Keep destructive confirmation, consent, and account-lockout information visible. Navigate immediately on success. |

### Authentication

The website uses the normal Devise password form and CSRF token. Its enhanced response carries the authorized destination. After an interrupted response, the form checks the current browser session before enabling a manual retry. The Universal Client uses the existing bearer-token API. A saved token must validate before a cold start can open financial data. A failed connection offers verification again or sign-out. A book already opened with a verified session can continue working locally during an outage.

Sign-in announces activity immediately and adds the secondary message after three seconds. The transport deadline includes reading the response body. A network failure never automatically replays credentials. An interrupted bearer response can be recovered only if the device has a saved token that validates for the submitted identity.

### Verification

Run the Rails session and localization integration tests, the Universal Vitest suite and TypeScript check. For the browser check, serve local Rails with the test database and start a local Universal Vite server. Set `INTERACTION_WEB_ORIGIN` and `INTERACTION_APP_ORIGIN` to their loopback origins and run `node clients/universal/scripts/interaction-smoke.mjs`. Set `INTERACTION_WEBKIT=1` for WebKit. The harness intercepts credential requests and uses fresh browser contexts.
