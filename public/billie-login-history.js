// Support Admin › Login History: "View More" / "Show Less" (docs/operations/LOGIN_HISTORY.md).
// The billie layout has no Turbo, so this script does the lazy loading. An account's five most recent sign-ins are
// requested only when an administrator first opens its row, and only once; Show Less hides them again.
// The fragment is server-rendered (ERB-escaped) HTML from the same origin.
(function () {
  "use strict";
  if (window.billieLoginHistory) return;
  window.billieLoginHistory = true;

  function label(details, open) {
    var closed = details.querySelector("[data-when-closed]");
    var opened = details.querySelector("[data-when-open]");
    if (closed) closed.hidden = open;
    if (opened) opened.hidden = !open;
  }

  function load(details, slot) {
    details.dataset.loaded = "loading";
    fetch(details.dataset.src, {credentials: "same-origin", headers: {Accept: "text/html"}, cache: "no-store"})
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.text();
      })
      .then(function (html) {
        slot.innerHTML = html;
        details.dataset.loaded = "yes";
      })
      .catch(function () {
        slot.textContent = "Could not load the recent sign-ins. Close and open View More to try again.";
        delete details.dataset.loaded;
      });
  }

  // "toggle" does not bubble, so listen in the capture phase.
  document.addEventListener("toggle", function (event) {
    var details = event.target;
    if (!(details instanceof HTMLDetailsElement) || !details.matches("[data-login-latest-more]")) return;
    var row = document.getElementById(details.querySelector("summary").getAttribute("aria-controls"));
    if (!row) return;
    var open = details.open;
    row.hidden = !open;
    label(details, open);
    details.querySelector("summary").setAttribute("aria-expanded", String(open));
    if (open && !details.dataset.loaded) load(details, row.querySelector("[data-login-recent-slot]"));
  }, true);
})();
