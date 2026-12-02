# Sidebar navigation: categories, display modes, Feature Library (2026-12-02)

One navigation architecture for the website (Rails) and the universal client (macOS, Windows, iOS,
Android: the same React code). Both read one registry and replay one set of shared cases.

| Concept | Where it lives | Scope | Stored as |
| --- | --- | --- | --- |
| Feature registry | `packages/shared-types/schema/module-catalog.json` (v6) | everyone | stable module ids, `group`, availability per surface |
| Feature visibility | `finance_module_preferences` / app replica (`services/moduleSync.ts`) | account, synchronized | per-module `sidebar_visible` choice; no row = catalog default |
| Default category | catalog `group` | everyone | fixed per module |
| Category structure (custom categories, names, moved features, pinned category order) | `finance_sidebar_orders.layout` / replica `sidebar_order.layout` | account, synchronized, same revision as the order | overrides only; `{}` = catalog structure |
| Category order + feature order | `finance_sidebar_orders.module_keys` (+ `layout.order` while pinned) / replica `sidebar_order` | account, synchronized | one list of module ids |
| Display mode (Grouped / Flat) | `localStorage["billie.sidebarLayout"]` | device (Settings › Appearance) | `"flat"` or absent (= Grouped) |

Rules (code: `arrangeCategories`, `sidebarCategories`, `sidebarModules` in
`packages/shared-types/src/modules.ts`; `arrange_categories`, `sidebar_categories`, `sidebar_modules` in
`app/models/finance/module_catalog.rb`; cases: `packages/shared-types/fixtures/module-preference-cases.json`):

- Default categories are the catalog groups: Overview & Intelligence, Financial Management, Analysis &
  Forecast, Tax, Add & Sync, System. Labels are translated (`billie.modules.groups.*`, `modules.groups.*`);
  ids are stable and never translated. A person can add custom categories, rename any category and move
  features between categories (see Category structure below).
- A category sits where its first module sits in the saved order; modules keep their relative order inside
  it; modules the order does not name follow in catalog order. A category the order does not name follows
  the named ones, except a category some surface cannot show at all (Tax is website-only today): it
  follows its catalog predecessor, because that surface never names it.
- The sidebar shows shown + available modules by category; empty categories are not rendered. Flat
  is exactly the same list without headings, so switching modes never changes entries or order and
  switching back restores the headings.
- Settings is a system entry outside every category, always last, never stored, never hideable.
- Sidebar customization saves the full order (every listed feature, category by category). Older apps and
  servers read the same list with their old rule (named entries first) and show the same flat order.

## Default and existing accounts

- New accounts: Financial Overview and AI Insight only (`default_sidebar_visible`). Everything else stays
  listed in the Feature Library and works when opened.
- Existing accounts: no data migration. Every stored visibility choice and saved order is read as before;
  the sidebar is now arranged by category. An older saved order that interleaved categories is shown
  category by category (each category where its first entry is). Display mode defaults to Grouped on
  every device until the person picks Flat.

## Tax

`tax_preparation` (Tax Preparation & Review, `/app/tax`, unchanged route) is its own module in the Tax
category, no longer a tab of AI Insight. It is not limited by region, country or nationality: availability
is per surface only. Jurisdiction-specific calculation is a separate concern and is not part of the
registry. The seven planned Tax modules have reserved ids in `planned_modules.tax`; they are not listed,
stored or routed until built (no placeholder pages).

## Feature Library and Sidebar customization

- Per feature: Show in sidebar (switch).
- Per category: a tri-state checkbox (checked / mixed / unchecked, `role=checkbox aria-checked`) shows all
  of a category's usable features, or hides all when all are shown. Website: `PATCH
  /app/settings/features/:group?scope=category`.
- Reorder categories and features by drag and drop or the arrow buttons (no JavaScript needed on the
  website: `move_category` / `move` + `direction`). Arrows and drags move a feature inside its category;
  "Move to" puts it in another category.
- Restore default categories (`scope=structure`: order and category structure) and Restore default features
  (`scope=selection`) are separate.

## Category structure (2026-12-02)

Stored in `finance_sidebar_orders.layout` (migration `20261202170000`, additive, default `{}`), so it shares
the order's revision and synchronizes with it. Code: `SidebarLayout`, `normalizeLayout`, `changeLayout` in
`modules.ts`; `normalize_layout`, `change_layout` in `ModuleCatalog`; shared cases `layout_normalize_cases`,
`layout_category_cases`, `layout_change_cases`.

```json
{ "custom": [{"id": "custom_abcdefgh", "name": "Bills"}],
  "names":  {"intelligence": "Home base"},
  "assign": {"budgets": "custom_abcdefgh"},
  "order":  ["custom_abcdefgh", "intelligence", "financial", "analytics", "tax", "add_sync", "system"] }
```

- Overrides only. `custom`: at most 12, ids `custom_` + 8 lowercase letters (letters only, so they fit
  the website's existing `[a-z_]` route constraint), names 1–40 characters after trimming. `names`:
  renamed catalog categories; an empty name restores the translated label. `assign`: only modules whose
  category differs from the catalog. Invalid parts are dropped on read, never an error.
- `order` is pinned while custom categories or moved features exist; otherwise it is empty and the
  category order is derived from the module order as before, so older apps and servers agree.
- Deleting a custom category returns its features to their catalog categories; no feature, choice or
  record is deleted. Catalog categories cannot be deleted. "Restore default categories" clears the whole
  layout and the order (the selection stays).
- Sync: the snapshot reports `sidebar_order.layout`; a request may send `sidebar_order.layout` with the
  order. A request without it (apps before 2026-12-02) keeps the saved layout. Mutations stored before
  the layout existed still match their retries (the request hash is unchanged when no layout is sent).
- Website: `PATCH /app/settings/sidebar` with `category_action=create|rename|delete`, `move` +
  `to_category`, or `move_category` + `direction`; every control works without JavaScript. A category
  drag also sends `category_order[]`, saved while the order is pinned.
- Apps: the same changes in Settings › Sidebar customization (`useModules().changeStructure`), queued
  with the order in the device replica (`services/moduleSync.ts`). No SQLite migration: the replica lives
  in localStorage like the order.
