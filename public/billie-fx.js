(() => {
  const host = document.querySelector("[data-fx-position]");
  if (!host || host.dataset.connected) return;
  host.dataset.connected = "true";
  async function refresh() {
    try {
      const response = await fetch(host.dataset.fxPosition, {credentials: "same-origin", redirect: "error", cache: "no-store"});
      if (!response.ok) throw new Error("unavailable");
      const html = await response.text();
      if (host.isConnected) host.innerHTML = html;
    } catch {
      if (host.isConnected) host.textContent = host.dataset.unavailable;
    }
  }
  void refresh();
  if (host.dataset.autoRefresh === "true") {
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 300000);
    window.addEventListener("pagehide", () => clearInterval(timer), {once: true});
  }
})();
