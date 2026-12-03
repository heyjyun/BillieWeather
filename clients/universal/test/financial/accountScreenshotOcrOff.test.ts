// With OCR off in the build (Production default), the apps have no account screenshot recognition:
// `accountScreenshotRecognizer()` is undefined, so the local backend has no `recognize` and the
// assistant shows no screenshot affordance, and the OCR layer is never touched.
export {};

vi.hoisted(() => vi.stubEnv("VITE_BILLIE_OCR_ENABLED", undefined));
vi.mock("../../src/services/ocrEngine", () => ({
  initOcrEngine: () => { throw new Error("unexpected OCR initialization"); },
  ocrEngine: () => { throw new Error("unexpected OCR engine access"); },
}));
const { accountScreenshotRecognizer, recognizeAccountScreenshot } = await import("../../src/accounts/screenshotOcr");
const { OCR_ENABLED, ocrWorkflowEnabled } = await import("../../src/services/ocrFeature");

it("is unavailable and never reaches the OCR layer when OCR is off", async () => {
  expect(OCR_ENABLED).toBe(false);
  expect(ocrWorkflowEnabled("account_screenshot")).toBe(false);
  expect(accountScreenshotRecognizer()).toBeUndefined();
  await expect(recognizeAccountScreenshot(new File([new Uint8Array(8)], "card.png"))).rejects.toMatchObject({ kind: "unavailable" });
});
