// The file picker has no name. Only the text the person reviews can enter a Rails form.
import { parseReceiptText, type OcrEngine } from "@billie/finance-core";
import { modules as onnxBuildModules } from "virtual:billie-ocr-onnx";
import { selectRailsEngine, type RailsEngineSources } from "./services/ocr/railsOcrEngine";
import { purgeLegacyModelCache } from "./services/ocr/legacyModelCache";
import { MAX_DOCUMENT_BYTES, readLocalDocument, ReceiptError } from "./services/ocr/readLocalDocument";

let engine: OcrEngine | undefined;
async function browserEngine() {
  if (engine) return engine;
  void purgeLegacyModelCache();
  const base = new URL("ocr/", new URL(import.meta.env.BASE_URL, location.origin));
  const chosen = await selectRailsEngine({
    onnxModules: onnxBuildModules as unknown as RailsEngineSources["onnxModules"],
    assetBase: import.meta.env.BASE_URL,
    tesseract: async () => {
      const [{ tesseractEngine }, { platformPixelDecoder }] = await Promise.all([import("./services/ocr/tesseractEngine"), import("./services/ocr/pixelInput")]);
      return tesseractEngine({
        workerPath: new URL("worker.min.js", base).href, langPath: new URL("lang", base).href,
        // No tesseract.js model cache (D-24): models come from this origin, through the browser's HTTP cache
        // (public files are served with a one-year max-age), so nothing script-writable is ever read back.
        corePath: new URL("core", base).href, cacheMethod: "none",
        // Pages reach Tesseract only as pixels decoded by the browser (services/ocr/pixelInput.ts).
        pixels: platformPixelDecoder(),
      });
    },
  });
  // PP-OCRv6 also gets pixels only from the browser: its Worker decodes with createImageBitmap, and its models
  // come from this origin's ocr/onnx/ files (no IndexedDB, no model cache).
  engine = chosen.engine;
  return engine;
}

const active = new Map<HTMLFormElement, AbortController>();

async function recognize(form: HTMLFormElement, file?: File) {
  active.get(form)?.abort();
  const controller = new AbortController();
  active.set(form, controller);
  const field = <T extends Element>(selector: string) => form.querySelector<T>(selector)!;
  const review = field<HTMLTextAreaElement>("[data-ocr-text]");
  const status = field<HTMLElement>("[role=status]");
  const cancel = field<HTMLButtonElement>("[data-ocr-cancel]");
  const save = field<HTMLButtonElement>("[type=submit]");
  const preview = field<HTMLElement>("[data-ocr-preview]");
  field<HTMLInputElement>("[data-ocr-checksum]").value = "";
  field<HTMLInputElement>("[data-ocr-filename]").value = "";
  save.disabled = true;
  review.value = "";
  review.disabled = true;
  cancel.hidden = !file;
  preview.textContent = "";
  status.textContent = form.dataset.waiting!;
  try {
    if (!file) return;
    if (file.size > MAX_DOCUMENT_BYTES) throw new ReceiptError("too_large");
    status.textContent = form.dataset.reading!;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const maxPages = Number(form.dataset.maxPages);
    const document = await readLocalDocument(bytes, file.name, browserEngine, maxPages, controller.signal, (page, total) => {
      if (!controller.signal.aborted) status.textContent = `${form.dataset.reading} ${page}/${total}`;
    });
    const checksum = await crypto.subtle.digest("SHA-256", bytes);
    if (controller.signal.aborted) return;
    const text = document.lines.map(line => line.text).join("\n");
    if (new TextEncoder().encode(text).length > Number(form.dataset.maxText)) throw new ReceiptError("too_large");
    if (form.dataset.browserOcr === "receipt") {
      const fields = parseReceiptText(document.lines, { defaultCurrency: form.dataset.currency || null, dateOrder: null });
      preview.textContent = [fields.merchant.value, fields.date.value, fields.total.value, fields.currency.value,
        ...fields.lineItems.map(item => [item.description, item.quantity, item.unitPrice, item.amount].filter(Boolean).join(" · "))].filter(Boolean).join("\n");
    }
    field<HTMLInputElement>("[data-ocr-checksum]").value = Array.from(new Uint8Array(checksum), byte => byte.toString(16).padStart(2, "0")).join("");
    field<HTMLInputElement>("[data-ocr-filename]").value = file.name;
    review.value = text;
    review.disabled = false;
    save.disabled = false;
    status.textContent = form.dataset.ready!;
  } catch (error) {
    if (!controller.signal.aborted) {
      const code = error instanceof ReceiptError ? error.code : undefined;
      status.textContent = (code === "too_large" ? form.dataset.tooLarge : code === "unsupported" ? form.dataset.unsupported : form.dataset.failure)!;
    }
  } finally {
    if (active.get(form) === controller) {
      active.delete(form);
      cancel.hidden = true;
      if (save.disabled) field<HTMLInputElement>("[data-ocr-file]").value = "";
      if (controller.signal.aborted) status.textContent = form.dataset.cancelled!;
    }
  }
}

document.addEventListener("change", event => {
  const input = event.target;
  if (input instanceof HTMLInputElement && input.matches("[data-ocr-file]") && input.form) {
    void recognize(input.form, input.files?.[0]);
  }
});
document.addEventListener("click", event => {
  const button = event.target;
  if (button instanceof HTMLButtonElement && button.matches("[data-ocr-cancel]") && button.form) active.get(button.form)?.abort();
});
function clearPage() {
  for (const form of document.querySelectorAll<HTMLFormElement>("form[data-browser-ocr]")) {
    void recognize(form);
  }
}
window.addEventListener("pagehide", clearPage);
document.addEventListener("turbo:before-cache", clearPage);
