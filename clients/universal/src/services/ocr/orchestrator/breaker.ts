// Per-engine circuit breaker (DECISIONS.md D-7). Counts engine faults only; a responsive engine
// that could not read a page is a success here.
import type { Clock } from "./clock";

export type BreakerState = "closed" | "open" | "half_open";

export interface BreakerOptions {
  /** Consecutive faults that open the breaker. */
  failureThreshold: number;
  cooldownMs: number;
  /** Cooldown doubles after each failed half-open probe, up to this. */
  maxCooldownMs: number;
}

export const DEFAULT_BREAKER: BreakerOptions = { failureThreshold: 3, cooldownMs: 30_000, maxCooldownMs: 300_000 };

export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private cooldown: number;
  private open = false;
  private probing = false;

  constructor(private readonly clock: Clock, private readonly options: BreakerOptions = DEFAULT_BREAKER) {
    this.cooldown = options.cooldownMs;
  }

  get state(): BreakerState {
    if (!this.open) return "closed";
    return this.clock.now() - this.openedAt >= this.cooldown ? "half_open" : "open";
  }

  /** Milliseconds until a half-open probe is allowed (0 when it already is). */
  get retryAfterMs(): number {
    return this.open ? Math.max(0, this.cooldown - (this.clock.now() - this.openedAt)) : 0;
  }

  get consecutiveFailures(): number { return this.failures; }

  /** True when a request may use the engine now. In half-open state only one probe at a time. */
  tryAcquire(): boolean {
    const state = this.state;
    if (state === "closed") return true;
    if (state === "open" || this.probing) return false;
    this.probing = true;
    return true;
  }

  success(): void {
    this.failures = 0;
    this.open = false;
    this.probing = false;
    this.cooldown = this.options.cooldownMs;
  }

  failure(): void {
    this.failures += 1;
    if (this.probing) {
      // The probe failed: open again for longer.
      this.probing = false;
      this.cooldown = Math.min(this.cooldown * 2, this.options.maxCooldownMs);
      this.trip();
    } else if (!this.open && this.failures >= this.options.failureThreshold) {
      this.trip();
    }
  }

  /** The request ended without telling anything about the engine (cancelled by the caller). */
  neutral(): void {
    this.probing = false;
  }

  private trip(): void {
    this.open = true;
    this.openedAt = this.clock.now();
  }
}
