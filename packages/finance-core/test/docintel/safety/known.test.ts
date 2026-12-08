// The loader H2 was developed against must be the H1 corpus, not a look-alike.
import { buildCorpus } from "../corpus";
import { buildKnown } from "./known";

test.each(["dev", "heldout", "blind"] as const)("buildKnown(%s) is buildCorpus(%s)", (split) => {
  expect(JSON.stringify(buildKnown(split))).toBe(JSON.stringify(buildCorpus(split)));
});

test("the calibration sets are new documents of the same families", () => {
  const [dev, calib] = [buildKnown("dev"), buildKnown("calib-dev")];
  expect(new Set(calib.map((item) => item.family))).toEqual(new Set(dev.map((item) => item.family)));
  const known = new Set(dev.map((item) => JSON.stringify(item.ocr)));
  expect(calib.filter((item) => known.has(JSON.stringify(item.ocr)))).toEqual([]);
});
