/// <reference lib="webworker" />
// The PP-OCRv6 Web Worker: ONNX Runtime Web (WebAssembly, one thread) plus the pipeline, off the UI
// thread. It is the ONLY worker: ORT's own proxy worker is disabled (the app's CSP has no blob: worker
// source) and multi-threading is off (it would need cross-origin isolation). Everything it loads comes
// from the app's own origin under ocr/onnx/ (ocrAssets.ts); images are decoded by the platform.
import { createOrtRuntime } from "./ortRuntime";
import { createOnnxWorkerHandler, type OnnxWorkerRequest, type OnnxWorkerResponse } from "./workerCore";

const scope = self as unknown as DedicatedWorkerGlobalScope;

const handle = createOnnxWorkerHandler({
  runtime: (assetUrl) => createOrtRuntime(assetUrl),
  async fetchAsset(url) {
    const response = await fetch(url, { credentials: "omit", redirect: "error" });
    if (!response.ok) throw new Error("asset_missing");
    return new Uint8Array(await response.arrayBuffer());
  },
  async decode(bytes) {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("no_canvas");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height);
      return { rgba: pixels.data, width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  },
  post: (message: OnnxWorkerResponse) => scope.postMessage(message),
});

scope.onmessage = (event: MessageEvent<OnnxWorkerRequest>) => { void handle(event.data); };
