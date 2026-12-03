// The real Worker message handling (workerCore.ts) behind the `OnnxWorkerLike` interface, in the test
// process: messages are delivered asynchronously as with a real Worker, and terminate() silences it.
import type { OnnxWorkerLike } from "../../src/services/ocr/onnx/onnxEngine";
import { createOnnxWorkerHandler, type OnnxWorkerDeps, type OnnxWorkerRequest } from "../../src/services/ocr/onnx/workerCore";

export interface TestWorker extends OnnxWorkerLike {
  terminated: boolean;
  received: OnnxWorkerRequest[];
}

export function inProcessWorker(deps: Omit<OnnxWorkerDeps, "post">): TestWorker {
  const worker: TestWorker = {
    onmessage: null,
    onerror: null,
    terminated: false,
    received: [],
    postMessage(message) {
      if (worker.terminated) return;
      worker.received.push(message);
      void handle(message);
    },
    terminate() { worker.terminated = true; },
  };
  const handle = createOnnxWorkerHandler({
    ...deps,
    post: (message) => { setTimeout(() => { if (!worker.terminated) worker.onmessage?.({ data: message }); }, 0); },
  });
  return worker;
}
