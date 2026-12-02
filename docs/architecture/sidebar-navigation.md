# Sidebar navigation: categories, display modes, Feature Library (2026-12-02)

One navigation architecture for the website (Rails) and the universal client (macOS, Windows, iOS,
Android: the same React code). Both read one registry and replay one set of shared cases.

| Concept | Where it lives | Scope | Stored as |
| --- | --- | --- | --- |
| Feature registry | `packages/shared-types/schema/module-catalog.json` (v6) | everyone | stable module ids, `group`, availability per surface |
| Feature visibility | `finance_module_preferences` / app replica (`services/moduleSync.ts`) | account, synchronized | per-module `sidebar_visible` choice; no row = catalog default |
| Category assignment | catalog `group` | everyone | fixed per module |
| Category order + feature order | `finance_sidebar_orders.module_keys` / replica `sidebar_order` | account, synchronized | one list of module ids |
| Display mode (Grouped / Flat) | `localStorage["billie.sidebarLayout"]` | device (Settings › Appearance) | `"flat"` or absent (= Grouped) |

Rules (code: `arrangeCategories`, `sidebarCategories`, `sidebarModules` in
`packages/shared-types/src/modules.ts`; `arrange_categories`, `sidebar_categories`, `sidebar_modules` in
`app/models/finance/module_catalog.rb`; cases: `packages/shared-types/fixtures/module-preference-cases.json`):

- Categories are the catalog groups: Overview & Intelligence, Financial Management, Analysis & Forecast,
  Tax, Add & Sync, System. Labels are translated (`billie.modules.groups.*`, `modules.groups.*`); ids are
  stable and never translated.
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
  website: `move_category` / `move` + `direction`). A feature moves only inside its category.
- Restore default order (`scope=structure`) and Restore default features (`scope=selection`) are separate.

## Not built yet

Custom categories, renaming categories and moving a feature to another category are **not
implemented**. They need an account-level layout document (proposed: `finance_sidebar_layouts` with
`user_id`, `document jsonb`, `revision`, plus a `sidebar_layout` field in the `ModulePreferenceSync`
snapshot/mutation, revision-checked like `sidebar_order`). Planned rules for that document: overrides only
(custom categories with stable `custom_*` ids, label overrides, module → category reassignments),
validated against the catalog; deleting a custom category returns its modules to their catalog group;
"Restore default structure" clears it. Nothing above would change.
