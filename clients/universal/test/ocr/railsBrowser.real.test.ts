// Start a disposable Rails test server with BILLIE_OCR_ENABLED=1, the browser OCR bundle (bin/build-web-ocr), and
// FactoryBot.create(:onboarded_user, email: "reader-fixture@example.invalid") in its isolated
// test database. Set BILLIE_TEST_RAILS_OCR_ORIGIN to that server's ephemeral loopback origin.
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const origin = process.env.BILLIE_TEST_RAILS_OCR_ORIGIN;
if (origin && !/^http:\/\/127\.0\.0\.1:[0-9]{5}$/.test(origin)) throw new Error("Expected an isolated loopback test server");

async function image(page: Page, lines: string[]) {
  const data = await page.evaluate((lines) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000;
    canvas.height = 600;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    ctx.font = "36px Arial";
    lines.forEach((line, index) => ctx.fillText(line, 40, 60 + index * 65));
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }, lines);
  return Buffer.from(data, "base64");
}

// A small two-page PDF with one text layer and one scanned image. Its offsets include the
// binary JPEG stream, so pdf.js reads the same kinds of objects as a real mixed statement.
function mixedPdf(jpeg: Buffer) {
  const blocks = [Buffer.from("%PDF-1.4\n")];
  const offsets = [0];
  function object(value: string | Buffer) {
    const index = offsets.length;
    offsets.push(blocks.reduce((sum, block) => sum + block.length, 0));
    blocks.push(Buffer.from(index + " 0 obj\n"), Buffer.from(value), Buffer.from("\nendobj\n"));
  }
  function stream(dictionary: string, bytes: Buffer) {
    return Buffer.concat([Buffer.from("<< " + dictionary + " /Length " + bytes.length + " >>\nstream\n"), bytes, Buffer.from("\nendstream")]);
  }
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>");
  object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 420] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>");
  object("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 420] /Resources << /XObject << /Pic 7 0 R >> >> /Contents 8 0 R >>");
  object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  object(stream("", Buffer.from("BT /F1 18 Tf 20 380 Td (2026-11-24 Synthetic Coffee -10.25) Tj ET")));
  object(stream("/Type /XObject /Subtype /Image /Width 1000 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", jpeg));
  object(stream("", Buffer.from("q 700 0 0 420 0 0 cm /Pic Do Q")));
  const xref = blocks.reduce((sum, block) => sum + block.length, 0);
  blocks.push(Buffer.from("xref\n0 9\n0000000000 65535 f \n" + offsets.slice(1).map(offset => String(offset).padStart(10, "0") + " 00000 n \n").join("")
    + "trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF"));
  return Buffer.concat(blocks);
}

describe.skipIf(!origin)("packaged local OCR on the Rails receipt and statement pages", () => {
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  const writes: string[] = [];
  const offsite: string[] = [];

  beforeAll(async () => {
    browser = await chromium.launch({ channel: process.env.BILLIE_TEST_CHROMIUM_CHANNEL, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
    context = await browser.newContext({ serviceWorkers: "block" });
    await context.route(/^https?:/, async route => {
      if (new URL(route.request().url()).origin !== origin) {
        offsite.push(route.request().url());
        await route.abort();
      } else {
        if (route.request().method() === "POST") writes.push(route.request().postData() || "");
        await route.continue();
      }
    });
    page = await context.newPage();
    await page.goto(origin + "/users/sign_in");
    await page.locator("#user_email").fill("reader-fixture@example.invalid");
    await page.locator("#user_password").fill("08h4f78hrc0ohw9f8heso");
    await Promise.all([page.waitForURL(url => url.pathname !== "/users/sign_in"), page.locator("form#new_user [type=submit]").click()]);
  }, 30_000);

  afterAll(async () => { await browser?.close(); }, 120_000);

  async function read(kind: "receipt" | "statement", filename: string, mimeType: string, buffer: Buffer) {
    await page.goto(origin + "/app/" + kind + "s");
    const form = page.locator("form[data-browser-ocr]");
    await form.waitFor();
    const before = writes.length;
    const remoteBefore = offsite.length;
    await form.locator("[data-ocr-file]").setInputFiles({ name: filename, mimeType, buffer });
    await page.waitForFunction(() => {
      const status = document.querySelector<HTMLFormElement>("form[data-browser-ocr]")!;
      return [status.dataset.ready, status.dataset.failure].includes(status.querySelector("[role=status]")?.textContent || "");
    }, undefined, { timeout: 60_000 });
    expect(await form.locator("[type=submit]").isEnabled()).toBe(true);
    expect(writes.length).toBe(before);
    expect(offsite.length).toBe(remoteBefore);
    return form;
  }

  it("recovers after cancelled or unreadable input without uploading a file", async () => {
    await page.goto(origin + "/app/receipts");
    const form = page.locator("form[data-browser-ocr]");
    const picker = form.locator("[data-ocr-file]");
    const before = writes.length;
    await picker.setInputFiles({ name: "unreadable.jpg", mimeType: "image/jpeg", buffer: Buffer.from("synthetic invalid image") });
    await page.waitForFunction(() => {
      const reader = document.querySelector<HTMLFormElement>("form[data-browser-ocr]")!;
      return reader.querySelector("[role=status]")?.textContent === reader.dataset.unsupported;
    });
    expect(await form.locator("[type=submit]").isDisabled()).toBe(true);
    const photo = await image(page, ["SYNTHETIC RECEIPT", "TOTAL $12.00"]);
    await picker.setInputFiles({ name: "cancel.jpg", mimeType: "image/jpeg", buffer: photo });
    await form.locator("[data-ocr-cancel]").click();
    await page.waitForFunction(() => {
      const reader = document.querySelector<HTMLFormElement>("form[data-browser-ocr]")!;
      return reader.querySelector("[role=status]")?.textContent === reader.dataset.cancelled;
    });
    expect(await form.locator("[type=submit]").isDisabled()).toBe(true);
    expect(await picker.inputValue()).toBe("");
    expect(writes.length).toBe(before);
  }, 30_000);

  it("previews a synthetic image receipt and sends only reviewed fields on explicit save", async () => {
    const photo = await image(page, ["SYNTHETIC COFFEE", "11/24/2026", "Tea 9.00", "SUBTOTAL $9.00", "TAX $1.25", "TOTAL $10.25", "CASH"]);
    const form = await read("receipt", "synthetic.jpg", "image/jpeg", photo);
    expect(await form.locator("[data-ocr-preview]").innerText()).toContain("10.25");
    await Promise.all([page.waitForURL(/\/app\/receipts\/[^/]+$/), form.locator("[type=submit]").click()]);
    expect(decodeURIComponent(writes.at(-1)!)).toContain("browser_document[text]");
    expect(writes.at(-1)!.length).toBeLessThan(photo.length);
    expect(await page.locator("#receipt_total").inputValue()).toBe("10.25");
  }, 75_000);

  it("reads both the text and scanned pages of a mixed statement locally and opens a review draft", async () => {
    const pdf = mixedPdf(await image(page, ["2026-11-25 Synthetic Market -20.00"]));
    const form = await read("statement", "mixed.pdf", "application/pdf", pdf);
    const text = await form.locator("[data-ocr-text]").inputValue();
    expect(text).toMatch(/Synthetic Coffee[\s\S]+Synthetic Market/);
    await Promise.all([page.waitForURL(/\/app\/statement_drafts\/[^/]+$/), form.locator("[type=submit]").click()]);
    expect(decodeURIComponent(writes.at(-1)!)).toContain("browser_document[text]");
    expect(writes.at(-1)!.length).toBeLessThan(pdf.length);
    expect(await page.locator('input[name="rows[1][description]"]').inputValue()).toBe("Synthetic Market");
  }, 75_000);
});
