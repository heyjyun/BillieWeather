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
// Deterministic refinement of an already-loaded definition ("make this a pie chart", "only last quarter"),
// used by the Report Builder as `studio.refine`. Pure and dependency-free like the rest of this index.
// (`resolve`, whole-report NL resolution, is re-exported through clients/universal/src/reports/deps.ts.)
export { refine, type RefineContext } from "./refine";
