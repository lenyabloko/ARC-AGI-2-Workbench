export function isRateLimitError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const status =
      (err as { status?: number; statusCode?: number }).status ??
      (err as { statusCode?: number }).statusCode;
    if (status === 429) return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('quota') ||
    msg.includes('too many requests')
  );
}

export function isTransientServerError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const status =
      (err as { status?: number; statusCode?: number }).status ??
      (err as { statusCode?: number }).statusCode;
    if (status === 502 || status === 503 || status === 504) return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('unavailable') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('fetch failed')
  );
}

export function parseRetryAfterMs(err: unknown): number | null {
  const msg = err instanceof Error ? err.message : String(err);

  // Google RPC RetryInfo format: "retryDelay":"42s" or "retryDelay": "12.5s"
  const retryDelayMatch = msg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
  if (retryDelayMatch) {
    const ms = Math.ceil(Number(retryDelayMatch[1]) * 1000);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.max(1000, Math.min(90_000, ms));
    }
  }

  // Human-readable Gemini error text: "Please retry in 38.4s" or "retry in 15s"
  const humanSecMatch = msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (humanSecMatch) {
    const ms = Math.ceil(Number(humanSecMatch[1]) * 1000);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.max(1000, Math.min(90_000, ms));
    }
  }

  // Milliseconds hint: "retry in 500ms"
  const humanMsMatch = msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*ms/i);
  if (humanMsMatch) {
    const ms = Math.ceil(Number(humanMsMatch[1]));
    if (Number.isFinite(ms) && ms > 0) {
      return Math.max(1000, Math.min(90_000, ms));
    }
  }

  return null;
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    }
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }

  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class GeminiRateLimiter {
  private readonly minGapMs: number;
  private nextSlotAt = 0;
  private cooldownUntil = 0;
  private consecutiveRateLimits = 0;
  private gateChain: Promise<void> = Promise.resolve();

  constructor(minGapMs = 1200) {
    this.minGapMs = Math.max(0, minGapMs);
  }

  private async acquireSlot(signal?: AbortSignal): Promise<void> {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }

      let waitMs = 0;
      let reservedSlot = false;

      const turn = this.gateChain.then(() => {
        if (signal?.aborted) return;
        const now = Date.now();
        if (this.cooldownUntil > now) {
          waitMs = this.cooldownUntil - now;
          reservedSlot = false;
          return;
        }
        const targetTime = Math.max(now, this.nextSlotAt);
        this.nextSlotAt = targetTime + this.minGapMs;
        waitMs = Math.max(0, targetTime - now);
        reservedSlot = true;
      });

      this.gateChain = turn.catch(() => undefined);
      await turn;

      if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }

      if (waitMs > 0) {
        await abortableSleep(waitMs, signal);
      }

      if (reservedSlot && this.cooldownUntil <= Date.now()) {
        return;
      }
    }
  }

  notifyRateLimit(suggestedMs?: number | null): number {
    this.consecutiveRateLimits += 1;
    const fallbackMs = Math.min(60_000, 12_000 * Math.pow(2, Math.min(2, this.consecutiveRateLimits - 1)));
    const waitMs = Math.max(2000, Math.min(90_000, suggestedMs ?? fallbackMs));
    const jitter = Math.floor(Math.random() * 600);
    const until = Date.now() + waitMs + jitter;
    if (until > this.cooldownUntil) {
      this.cooldownUntil = until;
    }
    if (until > this.nextSlotAt) {
      this.nextSlotAt = until;
    }
    return waitMs + jitter;
  }

  notifySuccess(): void {
    this.consecutiveRateLimits = 0;
  }

  getCooldownRemainingMs(): number {
    return Math.max(0, this.cooldownUntil - Date.now());
  }

  async schedule<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    await this.acquireSlot(signal);
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    return fn();
  }
}

export const sharedGeminiRateLimiter = new GeminiRateLimiter(1200);
