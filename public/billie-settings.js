// Settings Center: links made before the seven tabs pointed at a section of one long page
// (/app/settings#settings-currency). The registry's legacy anchors (rendered on #settings-tabs) say which
// tab holds each section now; open that tab and keep the anchor. Also keeps the active tab visible when
// the tab bar scrolls sideways on a narrow screen.
(() => {
  const tabs = document.getElementById("settings-tabs");
  if (!tabs) return;
  const anchor = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (anchor && !document.getElementById(anchor)) {
    let targets = {};
    try { targets = JSON.parse(tabs.dataset.legacyAnchors || "{}"); } catch { targets = {}; }
    const path = targets[anchor];
    if (typeof path === "string" && path.startsWith("/") && !path.startsWith("//") && path !== location.pathname) {
      location.replace(path + location.search + "#" + encodeURIComponent(anchor));
      return;
    }
  }
  tabs.querySelector("[aria-current=page]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
})();
