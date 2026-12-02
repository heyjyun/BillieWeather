// Applies the saved theme before first paint (loaded without defer in <head>).
// The choice ("light" | "dark"; absent = follow the system), the sidebar state and the sidebar layout live only in this
// browser's localStorage. Nothing here is sent to the server.
(function () {
  "use strict";
  try {
    var theme = window.localStorage.getItem("billie.theme");
    if (theme === "light" || theme === "dark") document.documentElement.setAttribute("data-theme", theme);
    // Sidebar mode (Settings › Appearance › Sidebar Appearance): "billie.sidebar.mode" is "expanded" | "collapsed"
    // (Icons Only) | "hidden"; an install that only ever saw the old boolean ("billie.sidebar" === "collapsed")
    // is read once as collapsed, otherwise expanded.
    var sidebarMode = window.localStorage.getItem("billie.sidebar.mode");
    if (sidebarMode !== "collapsed" && sidebarMode !== "hidden") sidebarMode = window.localStorage.getItem("billie.sidebar") === "collapsed" ? "collapsed" : "expanded";
    if (sidebarMode === "collapsed" || sidebarMode === "hidden") document.documentElement.setAttribute("data-sidebar", sidebarMode);
    if (sidebarMode === "expanded") {
      var width = parseInt(window.localStorage.getItem("billie.sidebar.width"), 10);
      if (!(width >= 200 && width <= 420)) width = 256;
      document.documentElement.style.setProperty("--bw-sidebar-width", width + "px");
    }
    // Settings › Appearance › Sidebar layout: "flat" hides the category headings; absent = Grouped (default).
    if (window.localStorage.getItem("billie.sidebarLayout") === "flat") document.documentElement.setAttribute("data-sidebar-layout", "flat");
  } catch (error) { /* storage unavailable: follow the system theme */ }
})();
