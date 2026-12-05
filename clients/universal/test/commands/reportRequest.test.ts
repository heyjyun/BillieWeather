import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { reportRequest } from "../../src/commands/reportRequest";

// The same corpus the server matcher (app/services/billie_command/report_request.rb) is tested against.
const corpus = JSON.parse(readFileSync(new URL("../../../../test/fixtures/files/billie_command/report_requests.json", import.meta.url), "utf8")) as { report: string[]; other: string[] };

describe("reportRequest (explicit report-generation requests)", () => {
  it.each(corpus.report)("opens the Report Builder for %s", (text) => {
    expect(reportRequest(text)).toBe(text);
  });

  it.each(corpus.other)("leaves %s to the ordinary rules", (text) => {
    expect(reportRequest(text)).toBeNull();
  });

  it("normalizes whitespace and refuses over-long text", () => {
    expect(reportRequest("  make   a spending report ")).toBe("make a spending report");
    expect(reportRequest(`make a report ${"x".repeat(200)}`)).toBeNull();
    expect(reportRequest("remake the report")).toBeNull(); // Latin cues match on word starts only
  });
});
