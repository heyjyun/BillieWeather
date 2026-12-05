// Reports 2.0 shared contracts and deterministic services (docs/architecture/reports-2.md).
export * from "./definition";
export * from "./facts";
export * from "./registry";
export * from "./validate";
export * from "./format";
export * from "./period";
export * from "./digest";
export * from "./engine";
export * from "./sections";
// Deterministic refinement of an already-loaded definition ("make this a pie chart", "only last quarter").
// `resolve` (whole-report NL resolution) stays re-exported through clients/universal/src/reports/deps.ts
// only, by that file's existing convention; `refine` is exported here instead purely because deps.ts has
// an unrelated in-progress edit on disk from another, unclaimed session at the time of writing (see
// docs/progress/REPORTS_2.md) that this change avoids touching — not a deliberate split worth keeping.
export { refine, type RefineContext } from "./refine";
