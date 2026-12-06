import assert from 'node:assert/strict';
import test from 'node:test';
import {
  abortableSleep,
  GeminiRateLimiter,
  isRateLimitError,
  isTransientServerError,
  parseRetryAfterMs,
} from './rateLimiter';

test('parseRetryAfterMs extracts Gemini retryDelay and human-readable retry durations', () => {
  assert.equal(
    parseRetryAfterMs(new Error('{"error":{"code":429,"details":[{"retryDelay":"42s"}]}}')),
    42000
  );
  assert.equal(
    parseRetryAfterMs(new Error('Quota exceeded. Please retry in 18.2s.')),
    18200
  );
  assert.equal(parseRetryAfterMs(new Error('Rate limit hit; retry in 2500ms')), 2500);
  assert.equal(parseRetryAfterMs(new Error('Some unrelated error')), null);
});

test('isRateLimitError and isTransientServerError classify upstream errors accurately', () => {
  assert.equal(isRateLimitError(new Error('429 RESOURCE_EXHAUSTED')), true);
  assert.equal(isRateLimitError(Object.assign(new Error('limit'), { status: 429 })), true);
  assert.equal(isRateLimitError(new Error('403 PERMISSION_DENIED')), false);

  assert.equal(isTransientServerError(new Error('503 Service Unavailable')), true);
  assert.equal(isTransientServerError(Object.assign(new Error('bad gateway'), { statusCode: 502 })), true);
  assert.equal(isTransientServerError(new Error('SyntaxError in generated code')), false);
});

test('GeminiRateLimiter enforces pacing gap and shared cooldown across concurrent callers', async () => {
  const limiter = new GeminiRateLimiter(60);
  const starts: number[] = [];

  await Promise.all([
    limiter.schedule(undefined, async () => {
      starts.push(Date.now());
    }),
    limiter.schedule(undefined, async () => {
      starts.push(Date.now());
    }),
    limiter.schedule(undefined, async () => {
      starts.push(Date.now());
    }),
  ]);

  assert.equal(starts.length, 3);
  assert.ok(starts[2] - starts[0] >= 90, `Expected staggered start, got ${starts[2] - starts[0]}ms`);

  const appliedCooldown = limiter.notifyRateLimit(2000);
  assert.ok(appliedCooldown >= 2000);
  assert.ok(limiter.getCooldownRemainingMs() > 1500);

  const ac = new AbortController();
  setTimeout(() => ac.abort(), 25);
  await assert.rejects(
    () => abortableSleep(5000, ac.signal),
    (err: unknown) => err instanceof Error && err.name === 'AbortError'
  );
});
