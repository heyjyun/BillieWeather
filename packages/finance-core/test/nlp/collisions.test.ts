// Lexicon names against ordinary language (see collisionCheck.ts). Fails on a collision nobody reviewed.
// Report for triage:  COLLISIONS_REPORT=/path/out.tsv npx vitest run ../../packages/finance-core/test/nlp/collisions.test.ts
import { writeFileSync } from "node:fs";
import { normalizeDescription, resolveMerchant } from "../../src/nlp";
import { describeCollision, findCollisions, loadAllowlist, reviewCollisions } from "./collisionCheck";

describe("lexicon collisions with ordinary language", () => {
  const collisions = findCollisions();
  const review = reviewCollisions(collisions, loadAllowlist());
  if (process.env.COLLISIONS_REPORT) {
    writeFileSync(process.env.COLLISIONS_REPORT, collisions.map((c) => [c.alias, c.probe, c.source, c.method, c.distance, c.entity].join("\t")).join("\n"));
  }

  it("has no unreviewed collision", () => {
    expect(review.unreviewed.map(describeCollision)).toEqual([]);
  });
  it("has no stale allowlist entry", () => {
    expect(review.stale).toEqual([]);
  });
  it("gives a reason for every allowlist entry", () => {
    expect(review.unreasoned).toEqual([]);
  });
  it("detects a collision when the allowlist is empty (checker self-test)", () => {
    // "kindly" is one edit from the strong name "kindle": reviewed, so allowlisted, but the sweep must still see it.
    expect(collisions.some((c) => c.probe === "kindly" && c.alias === "kindle" && c.method === "fuzzy")).toBe(true);
    expect(reviewCollisions(collisions, []).unreviewed.length).toBe(collisions.length);
    expect(reviewCollisions([], [{ alias: "kindle", probes: ["kindly"], reason: "reviewed example" }]).stale).toEqual(["kindle / kindly"]);
  });
  it("keeps exact-only names exact (x): the ordinary word does not resolve, the brand does", () => {
    const resolve = (text: string) => resolveMerchant(normalizeDescription(text))?.entity.id ?? null;
    expect(resolve("PUBLIC LIBRARY")).toBeNull();
    expect(resolve("PUBLIX #1234 TAMPA FL")).not.toBeNull();
    expect(resolve("WICKER PARK LOFTS RESIDENT PMT.")).toBeNull();
    expect(resolve("DOCTOR VISIT")).toBeNull();
  });
}, 300000);
