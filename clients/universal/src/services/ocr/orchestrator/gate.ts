// A counting semaphore with a bounded waiting list: the orchestrator's queue (and each engine's
// own concurrency limit). Waiting is cancellable; a full list refuses at once.
import { OcrEngineError } from "@billie/finance-core";

export type Release = () => void;

interface Waiter {
  grant: (release: Release) => void;
  reject: (error: OcrEngineError) => void;
  detach: () => void;
}

export class Gate {
  private active = 0;
  private readonly waiting: Waiter[] = [];
  private closed = false;

  constructor(private readonly limit: number, private readonly maxWaiting: number, private readonly engine: string | null = null) {
    if (!(limit >= 1)) throw new RangeError("limit must be at least 1");
  }

  get running(): number { return this.active; }
  get queued(): number { return this.waiting.length; }

  acquire(signal?: AbortSignal): Promise<Release> {
    if (this.closed) return Promise.reject(new OcrEngineError("shutdown", { engine: this.engine }));
    if (signal?.aborted) return Promise.reject(new OcrEngineError("cancelled", { engine: this.engine }));
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(this.releaser());
    }
    if (this.waiting.length >= this.maxWaiting) return Promise.reject(new OcrEngineError("queue_full", { engine: this.engine }));
    return new Promise<Release>((resolve, reject) => {
      const abort = () => {
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new OcrEngineError("cancelled", { engine: this.engine }));
      };
      const waiter: Waiter = {
        grant: (release) => { signal?.removeEventListener("abort", abort); resolve(release); },
        reject: (error) => { signal?.removeEventListener("abort", abort); reject(error); },
        detach: () => signal?.removeEventListener("abort", abort),
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.waiting.push(waiter);
    });
  }

  /** Refuses every waiting and future request; running holders keep their slots until they release. */
  close(): void {
    this.closed = true;
    for (const waiter of this.waiting.splice(0)) waiter.reject(new OcrEngineError("shutdown", { engine: this.engine }));
  }

  private releaser(): Release {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next.grant(this.releaser()); // the slot passes on; `active` is unchanged
      else this.active -= 1;
    };
  }
}
