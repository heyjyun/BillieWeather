// Demo Data Studio: drives a DemoStudio::ImportRun from its workspace page. Each POST to `work` runs the import
// for a bounded time on the server (Cloud Run gives CPU only to requests) and answers its status; the page asks
// again until the run is finished, then reloads to show the imported workspace. Another tab or request holding
// the run answers 409: this page then only watches. Closing the page pauses the run; it resumes on return.
(function () {
  "use strict";
  var panel = document.getElementById("demo-studio-import");
  if (!panel || panel.dataset.started) return;
  panel.dataset.started = "1";
  var token = document.querySelector('meta[name="csrf-token"]');
  var active = { queued: true, running: true };
  var failures = 0;

  function show(status) {
    var run = status && status.import;
    if (!run) return;
    panel.dataset.state = run.state;
    var stage = panel.querySelector("[data-import-stage]");
    if (stage) {
      var text = run.stage || "";
      if (run.stage_index != null && run.stages) {
        text = panel.dataset.stageTemplate.replace("%{index}", Math.min(run.stage_index + 1, run.stages)).replace("%{count}", run.stages).replace("%{stage}", run.stage);
      }
      if (run.total) text += " · " + run.done + "/" + run.total;
      stage.textContent = text;
    }
    var bar = panel.querySelector("[data-import-progress]");
    if (bar && run.total) { bar.max = run.total; bar.value = run.done || 0; }
    var error = panel.querySelector("[data-import-error]");
    if (error) error.textContent = run.error || "";
  }

  function request(method, url) {
    return fetch(url, {
      method: method,
      credentials: "same-origin",
      headers: { "Accept": "application/json", "X-CSRF-Token": token ? token.content : "" }
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (body) { return { code: response.status, body: body }; });
    });
  }

  function next(delay) { setTimeout(step, delay); }

  function step() {
    if (document.hidden) return next(2000);
    request("POST", panel.dataset.workUrl).then(function (result) {
      failures = 0;
      var run = result.body && result.body.import;
      show(result.body);
      if (!run) return next(5000);
      if (!active[run.state]) return window.location.reload();
      // 409: another request is running it; watch and try again.
      next(result.code === 409 ? 4000 : 500);
    }).catch(function () {
      // A dropped request (deploy, network, timeout): the last committed step stands; ask again.
      failures += 1;
      var waiting = panel.querySelector("[data-import-waiting]");
      if (waiting && failures > 3) waiting.textContent = panel.dataset.paused;
      next(Math.min(30000, 3000 * failures));
    });
  }

  if (active[panel.dataset.state]) next(300);
})();
