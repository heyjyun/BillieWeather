// packages/reporting/schema/report-definition.v1.schema.json is the backend-independent contract. Every system
// template must satisfy it, its enumerations must equal the registries, and structurally broken definitions
// must fail it. A minimal JSON Schema 2020-12 evaluator for the keywords the schema uses (no dependency).
import schema from "../../schema/report-definition.v1.schema.json";
import fixture from "../../fixtures/validation/cases.json";
import { DIMENSIONS, EXPORT_FORMATS, METRICS, TEMPLATES, VISUALIZATIONS, definitionFromTemplate } from "../../src/studio/registry";
import { SECTIONS } from "../../src/studio/validate";
import { resolve } from "../../src/studio/resolve";

type Schema = Record<string, unknown>;
const root = schema as unknown as Schema;

function deref(node: Schema): Schema {
  const ref = node.$ref as string | undefined;
  if (!ref) return node;
  const name = ref.replace("#/$defs/", "");
  return deref((root.$defs as Record<string, Schema>)[name]);
}
const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

/** Returns the JSON pointer paths that fail; empty = valid. */
export function check(value: unknown, node: Schema = root, path = ""): string[] {
  const s = deref(node);
  const errors: string[] = [];
  if (s.const !== undefined && value !== s.const) errors.push(`${path} const`);
  if (s.enum && !(s.enum as unknown[]).includes(value)) errors.push(`${path} enum`);
  if (s.type) {
    const t = typeOf(value);
    const want = s.type as string;
    if (!(t === want || (want === "number" && (t === "integer" || t === "number")))) return [`${path} type`];
  }
  if (s.oneOf) {
    const passing = (s.oneOf as Schema[]).filter((option) => check(value, option, path).length === 0).length;
    if (passing !== 1) errors.push(`${path} oneOf(${passing})`);
  }
  if (s.anyOf && !(s.anyOf as Schema[]).some((option) => check(value, option, path).length === 0)) errors.push(`${path} anyOf`);
  if (typeof value === "string") {
    if (s.maxLength !== undefined && value.length > (s.maxLength as number)) errors.push(`${path} maxLength`);
    if (s.minLength !== undefined && value.length < (s.minLength as number)) errors.push(`${path} minLength`);
    if (s.pattern && !new RegExp(s.pattern as string, "u").test(value)) errors.push(`${path} pattern`);
  }
  if (typeof value === "number") {
    if (s.minimum !== undefined && value < (s.minimum as number)) errors.push(`${path} minimum`);
    if (s.maximum !== undefined && value > (s.maximum as number)) errors.push(`${path} maximum`);
  }
  if (Array.isArray(value)) {
    if (s.maxItems !== undefined && value.length > (s.maxItems as number)) errors.push(`${path} maxItems`);
    if (s.minItems !== undefined && value.length < (s.minItems as number)) errors.push(`${path} minItems`);
    if (s.items) value.forEach((item, i) => errors.push(...check(item, s.items as Schema, `${path}/${i}`)));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of (s.required as string[] | undefined) ?? []) if (!(key in obj)) errors.push(`${path}/${key} required`);
    const props = (s.properties as Record<string, Schema> | undefined) ?? {};
    for (const [key, v] of Object.entries(obj)) {
      if (props[key]) errors.push(...check(v, props[key], `${path}/${key}`));
      else if (s.additionalProperties === false) errors.push(`${path}/${key} additionalProperties`);
    }
  }
  return errors;
}

const defs = root.$defs as Record<string, { enum?: string[] }>;

describe("Report Definition JSON Schema (2020-12)", () => {
  it("declares draft 2020-12 and the billie-report/1 schema id", () => {
    expect(root.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect((root.properties as Record<string, Schema>).schema).toEqual({ const: "billie-report/1" });
  });
  it("enumerations equal the registries", () => {
    expect(defs.metricId.enum).toEqual(METRICS.map((m) => m.id));
    expect(defs.dimensionId.enum).toEqual(DIMENSIONS.map((d) => d.id));
    expect(defs.visualizationId.enum).toEqual(VISUALIZATIONS.map((v) => v.id));
    expect(defs.exportFormatId.enum).toEqual(EXPORT_FORMATS.map((f) => f.id));
    expect(defs.sectionId.enum).toEqual([...SECTIONS]);
  });
  it("every system template (raw and as instantiated) validates", () => {
    for (const entry of TEMPLATES) {
      expect({ id: entry.id, errors: check(entry.definition) }).toEqual({ id: entry.id, errors: [] });
      expect({ id: entry.id, errors: check(definitionFromTemplate(entry.id)) }).toEqual({ id: entry.id, errors: [] });
    }
  });
  it("definitions the resolver composes validate", () => {
    for (const text of ["spending by merchant last quarter as a bar chart", "上个月按类别的支出饼图", "月別の収入推移", "savings rate this year", "open balance sheet"]) {
      const out = resolve(text, { locale: "en", today: "2026-12-03" });
      expect({ text, errors: check(out.definition) }).toEqual({ text, errors: [] });
    }
  });
  it("fixtures that validate.ts accepts also satisfy the schema", () => {
    for (const c of (fixture as { cases: Array<{ name: string; definition: unknown; expected: { ok: boolean } }> }).cases) {
      if (c.expected.ok) expect({ name: c.name, errors: check(c.definition) }).toEqual({ name: c.name, errors: [] });
    }
  });
  it("structurally broken definitions fail", () => {
    const base = definitionFromTemplate("spending_breakdown");
    expect(check({ ...base, schema: "billie-report/2" })).not.toEqual([]);
    expect(check({ ...base, blocks: [{ id: "x", type: "script", src: "javascript:alert(1)" }] })).not.toEqual([]);
    expect(check({ ...base, blocks: [{ id: "x", type: "chart", query: { metrics: ["DROP TABLE"], dimensions: [] }, visualization: { type: "bar" } }] })).not.toEqual([]);
    expect(check({ ...base, sql: "select 1" })).toContain("/sql additionalProperties");
    expect(check({ ...base, period: { preset: "custom", start: "2026-01-01" } })).not.toEqual([]);
    expect(check({ ...base, currency: "usd" })).not.toEqual([]);
    const { title: _title, ...untitled } = base;
    expect(check(untitled)).toContain("/title required");
  });
});
