// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { newlyDisplayed, resetDisplayed } from "../src/insights/displayedOnce";

const cards = (...ids: string[]) => ids.map(id => ({ id }));

describe("newlyDisplayed", () => {
  beforeEach(() => { sessionStorage.clear(); resetDisplayed(); });

  it("returns each card once per session, across refreshes and page loads", () => {
    expect(newlyDisplayed("https://a.test", cards("1", "2", "2"))).toEqual(["1", "2"]);
    expect(newlyDisplayed("https://a.test", cards("1", "2"))).toEqual([]);
    expect(newlyDisplayed("https://a.test", cards("2", "3"))).toEqual(["3"]);
    resetMemoryOnly();
    expect(newlyDisplayed("https://a.test", cards("1", "3", "4"))).toEqual(["4"]); // survives a reload via sessionStorage
  });

  it("keeps servers apart and works without storage", () => {
    newlyDisplayed("https://a.test", cards("1"));
    expect(newlyDisplayed("https://b.test", cards("1"))).toEqual(["1"]);
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error("quota"); };
    try {
      expect(newlyDisplayed("https://c.test", cards("9"))).toEqual(["9"]);
      expect(newlyDisplayed("https://c.test", cards("9"))).toEqual([]);
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});

// A full page reload loses module memory but keeps sessionStorage.
function resetMemoryOnly() {
  const saved = Object.entries(sessionStorage);
  resetDisplayed();
  for (const [key, value] of saved) sessionStorage.setItem(key, value);
}
