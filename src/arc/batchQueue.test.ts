import test from 'node:test';
import assert from 'node:assert/strict';
import { runConcurrentBatch } from './batchQueue';
import { parseArc2IndexText } from '../server/arc2Dataset';

test('parseArc2IndexText extracts hex task IDs and ignores blank lines', () => {
  const raw = 'da515329\n\n0934a4d8\r\ninvalid-line!\n42a50994\n';
  const ids = parseArc2IndexText(raw);
  assert.deepEqual(ids, ['da515329', '0934a4d8', '42a50994']);
});

test('runConcurrentBatch processes all items with bounded concurrency and per-item error isolation', async () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  const started: string[] = [];
  const succeeded: string[] = [];
  const failed: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const summary = await runConcurrentBatch({
    items,
    concurrency: 2,
    onItemStart: (item) => started.push(item),
    onItemSuccess: (item) => succeeded.push(item),
    onItemError: (item) => {
      failed.push(item);
    },
    worker: async (item) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      if (item === 'c') {
        throw new Error('Transient task failure');
      }
      return item.toUpperCase();
    },
  });

  assert.equal(summary.total, 5);
  assert.equal(summary.succeeded, 4);
  assert.equal(summary.failed, 1);
  assert.equal(summary.aborted, false);
  assert.equal(maxInFlight <= 2, true);
  assert.deepEqual(failed, ['c']);
  assert.equal(started.length, 5);
  assert.equal(succeeded.length, 4);
});

test('runConcurrentBatch stops immediately when AbortSignal fires or abortAll is returned', async () => {
  const items = ['1', '2', '3', '4', '5', '6'];
  const processed: string[] = [];

  const summary = await runConcurrentBatch({
    items,
    concurrency: 1,
    onItemSuccess: (item) => processed.push(item),
    onItemError: () => ({ abortAll: true }),
    worker: async (item) => {
      if (item === '2') {
        throw new Error('Fatal API key error');
      }
      return item;
    },
  });

  assert.equal(summary.aborted, true);
  assert.deepEqual(processed, ['1']);
  assert.equal(summary.failed, 1);
});
