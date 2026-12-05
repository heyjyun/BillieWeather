import { configure } from "@testing-library/dom";

// Cold SQL/WASM initialization and lazy page loading can exceed the DOM library's 1s default, and 3 s
// when the machine is loaded (featureLibrary's lazy pages, 2026-12-05). Keep assertions unchanged and wait for
// the condition instead of adding arbitrary sleeps; a findBy resolves as soon as its element appears.
configure({ asyncUtilTimeout: 8000 });

// The app keeps the open Settings tab in the address (#/settings/<tab>) so a reload reopens it. Tests
// share one window, so start every test without it.
afterEach(() => {
  if (typeof window !== "undefined" && window.location.hash.startsWith("#/settings")) window.history.replaceState(null, "", window.location.pathname + window.location.search);
});
