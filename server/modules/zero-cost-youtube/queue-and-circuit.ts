// ============================================================================
// Zero-Cost YouTube Discovery Engine — Queue, Deduplication & Circuit Breaker
// Strictly server-only primitives (Node native TS compatible).
// ============================================================================

export interface SerialJitterQueueOptions {
  minDelayMs?: number;
  maxDelayMs?: number;
  randomFn?: () => number;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Processes tasks strictly one at a time (serial execution, zero parallel bursts)
 * with randomized jitter delay between consecutive calls (default 800ms–1500ms).
 */
export class SerialJitterQueue {
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly randomFn: () => number;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private tail: Promise<void> = Promise.resolve();
  private hasDispatched = false;
  private pendingCount = 0;

  constructor(options: SerialJitterQueueOptions = {}) {
    const min = Math.max(0, Math.floor(options.minDelayMs ?? 800));
    const max = Math.max(min, Math.floor(options.maxDelayMs ?? 1500));
    this.minDelayMs = min;
    this.maxDelayMs = max;
    this.randomFn = options.randomFn ?? Math.random;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  public getPendingCount(): number {
    return this.pendingCount;
  }

  private computeJitterDelayMs(): number {
    if (this.maxDelayMs <= 0) return 0;
    if (this.minDelayMs === this.maxDelayMs) return this.minDelayMs;
    const r = Math.min(1, Math.max(0, this.randomFn()));
    return Math.round(this.minDelayMs + r * (this.maxDelayMs - this.minDelayMs));
  }

  public enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason instanceof Error ? signal.reason : new Error('Request aborted'),
      );
    }

    this.pendingCount += 1;

    const runTask = async (): Promise<T> => {
      try {
        if (signal?.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error('Request aborted');
        }
        if (this.hasDispatched) {
          const delayMs = this.computeJitterDelayMs();
          if (delayMs > 0) {
            await this.sleepFn(delayMs, signal);
          }
        }
        if (signal?.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error('Request aborted');
        }
        this.hasDispatched = true;
        return await task();
      } finally {
        this.pendingCount = Math.max(0, this.pendingCount - 1);
      }
    };

    const resultPromise = this.tail.then(runTask, runTask);
    this.tail = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }
}

/**
 * Coalesces concurrent identical normalized search keys into a single shared Promise.
 */
export class InFlightDeduplicator {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  public has(key: string): boolean {
    return this.inFlight.has(key);
  }

  public size(): number {
    return this.inFlight.size;
  }

  public run<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }
    const created = Promise.resolve()
      .then(factory)
      .finally(() => {
        if (this.inFlight.get(key) === created) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, created);
    return created;
  }
}

export interface CircuitBreakerOptions {
  cooldownMs?: number;
  failureThreshold?: number;
  nowFn?: () => number;
}

export interface CircuitBreakerSnapshot {
  open: boolean;
  consecutiveFailures: number;
  cooldownUntilMs: number | null;
  remainingCooldownMs: number;
  lastTripReason: string | null;
  totalTrips: number;
}

export const DEFAULT_CIRCUIT_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Tracks consecutive failures and opens a timed cooldown circuit on blocks/rate-limits.
 */
export class CircuitBreaker {
  private readonly cooldownMs: number;
  private readonly failureThreshold: number;
  private readonly nowFn: () => number;

  private consecutiveFailures = 0;
  private cooldownUntilMs: number | null = null;
  private lastTripReason: string | null = null;
  private totalTrips = 0;

  constructor(options: CircuitBreakerOptions = {}) {
    this.cooldownMs = Math.max(1, Math.floor(options.cooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS));
    this.failureThreshold = Math.max(1, Math.floor(options.failureThreshold ?? 1));
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public isOpen(): boolean {
    if (this.cooldownUntilMs === null) return false;
    if (this.nowFn() >= this.cooldownUntilMs) {
      this.cooldownUntilMs = null;
      this.consecutiveFailures = 0;
      return false;
    }
    return true;
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.cooldownUntilMs = null;
    this.lastTripReason = null;
  }

  public recordFailure(reason = 'UPSTREAM_FAILURE'): boolean {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.trip(reason);
      return true;
    }
    this.lastTripReason = reason;
    return false;
  }

  public trip(reason: string): void {
    this.consecutiveFailures = Math.max(this.consecutiveFailures + 1, this.failureThreshold);
    this.cooldownUntilMs = this.nowFn() + this.cooldownMs;
    this.lastTripReason = reason;
    this.totalTrips += 1;
  }

  public reset(): void {
    this.consecutiveFailures = 0;
    this.cooldownUntilMs = null;
    this.lastTripReason = null;
  }

  public getSnapshot(): CircuitBreakerSnapshot {
    const open = this.isOpen();
    const remainingCooldownMs =
      open && this.cooldownUntilMs !== null ? Math.max(0, this.cooldownUntilMs - this.nowFn()) : 0;
    return {
      open,
      consecutiveFailures: this.consecutiveFailures,
      cooldownUntilMs: open ? this.cooldownUntilMs : null,
      remainingCooldownMs,
      lastTripReason: this.lastTripReason,
      totalTrips: this.totalTrips,
    };
  }
}

const RATE_LIMIT_OR_BLOCK_PATTERN =
  /\b(?:429|403|too\s+many\s+requests|rate\s*limit|bot\s*check|confirm\s+you['’]?re\s+not\s+a\s+bot|sign\s+in\s+to\s+confirm|consent|captcha|blocked|forbidden|quota|precondition_failed)\b/i;

export function isRateLimitOrBlockError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus === 429 || httpStatus === 403) return true;
  if (!err) return false;
  if (typeof err === 'object') {
    const rec = err as { status?: unknown; status_code?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
    const numericStatus =
      typeof rec.status === 'number'
        ? rec.status
        : typeof rec.status_code === 'number'
          ? rec.status_code
          : typeof rec.statusCode === 'number'
            ? rec.statusCode
            : undefined;
    if (numericStatus === 429 || numericStatus === 403) return true;
    if (typeof rec.message === 'string' && RATE_LIMIT_OR_BLOCK_PATTERN.test(rec.message)) {
      return true;
    }
    if (typeof rec.code === 'string' && RATE_LIMIT_OR_BLOCK_PATTERN.test(rec.code)) {
      return true;
    }
  }
  const text = err instanceof Error ? err.message : String(err);
  return RATE_LIMIT_OR_BLOCK_PATTERN.test(text);
}

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error(`${label} aborted`));
      return;
    }

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal?.reason instanceof Error ? signal.reason : new Error(`${label} aborted`));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}
