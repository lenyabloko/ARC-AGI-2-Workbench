import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSubmissionPayload,
  compareGrids,
  createInitialAttemptState,
  executeTransformCode,
  flipGridHorizontal,
  floodFillGrid,
  parseArcTaskJson,
  resizeGrid,
  rotateGrid90,
  validateArcGrid,
  verifyProgramOnTask,
} from './engine';
import { SAMPLE_ARC_TASKS } from './sampleTasks';

test('validateArcGrid accepts valid 0-9 rectangular grids and rejects invalid inputs', () => {
  assert.equal(validateArcGrid([[0, 1], [2, 9]]), true);
  assert.equal(validateArcGrid([]), false);
  assert.equal(validateArcGrid([[0, 10]]), false);
  assert.equal(validateArcGrid([[0, 1], [2]]), false);
});

test('grid transforms rotate, flip, resize, and flood fill deterministically', () => {
  const g = [
    [1, 2],
    [3, 4],
  ];
  assert.deepEqual(rotateGrid90(g), [
    [3, 1],
    [4, 2],
  ]);
  assert.deepEqual(flipGridHorizontal(g), [
    [2, 1],
    [4, 3],
  ]);
  assert.deepEqual(resizeGrid(g, 3, 3, 0), [
    [1, 2, 0],
    [3, 4, 0],
    [0, 0, 0],
  ]);
  assert.deepEqual(
    floodFillGrid(
      [
        [0, 0, 1],
        [0, 1, 1],
      ],
      0,
      0,
      8
    ),
    [
      [8, 8, 1],
      [8, 1, 1],
    ]
  );
});

test('parseArcTaskJson handles both single-task JSON and multi-task dictionary JSON', () => {
  const singleJson = JSON.stringify({
    train: [{ input: [[0, 1]], output: [[1, 0]] }],
    test: [{ input: [[2, 3]] }],
  });
  const singleTasks = parseArcTaskJson(singleJson, 'abc123.json', 'local');
  assert.equal(singleTasks.length, 1);
  assert.equal(singleTasks[0].id, 'abc123');

  const bundleJson = JSON.stringify({
    task_a: { train: [{ input: [[1]], output: [[2]] }], test: [{ input: [[3]] }] },
    task_b: { train: [{ input: [[4]], output: [[5]] }], test: [{ input: [[6]] }] },
  });
  const bundleTasks = parseArcTaskJson(bundleJson, 'challenges.json', 'drive');
  assert.equal(bundleTasks.length, 2);
  assert.equal(bundleTasks[0].source, 'drive');
  assert.equal(bundleTasks[1].id, 'task_b');

  // Native r7 format with wrapped { grid } objects
  const r7Wrapped = JSON.stringify({
    d0_in: { grid: [[0, 1], [1, 0]] },
    d0_out: { grid: [[2, 3], [3, 2]] },
    d1_in: { grid: [[4, 5]] },
    d1_out: { grid: [[5, 4]] },
    t0_in: { grid: [[6, 7]] },
  });
  const wrappedTasks = parseArcTaskJson(r7Wrapped, '007bbfb7.json', 'local');
  assert.equal(wrappedTasks.length, 1);
  assert.equal(wrappedTasks[0].id, '007bbfb7');
  assert.equal(wrappedTasks[0].train.length, 2);
  assert.deepEqual(wrappedTasks[0].train[0].output, [[2, 3], [3, 2]]);
  assert.deepEqual(wrappedTasks[0].test[0].input, [[6, 7]]);

  // Native r7 format with raw 2D grid arrays
  const r7Raw = JSON.stringify({
    d0_in: [[1, 1]],
    d0_out: [[9, 9]],
    t0_in: [[2, 2]],
    t0_out: [[8, 8]],
  });
  const rawTasks = parseArcTaskJson(r7Raw, '00d62c1b.json', 'drive');
  assert.equal(rawTasks.length, 1);
  assert.deepEqual(rawTasks[0].train[0].input, [[1, 1]]);
  assert.deepEqual(rawTasks[0].test[0].output, [[8, 8]]);
});

test('compareGrids detects exact match, partial diff coordinates, and dimension mismatch', () => {
  const exact = compareGrids(
    [
      [1, 2],
      [3, 4],
    ],
    [
      [1, 2],
      [3, 4],
    ]
  );
  assert.equal(exact.exactMatch, true);
  assert.equal(exact.cellAccuracy, 100);
  assert.equal(exact.diffCoords.length, 0);

  const partial = compareGrids(
    [
      [1, 9],
      [3, 4],
    ],
    [
      [1, 2],
      [3, 4],
    ]
  );
  assert.equal(partial.exactMatch, false);
  assert.equal(partial.cellAccuracy, 75);
  assert.deepEqual(partial.diffCoords, [{ r: 0, c: 1, predicted: 9, expected: 2 }]);
});

test('executeTransformCode blocks disallowed globals and returns clear errors', () => {
  const blocked = executeTransformCode('function transform(g){ return fetch("/"); }', [[0]]);
  assert.equal(blocked.output, null);
  assert.ok(blocked.error?.includes('disallowed'));
});

test('all curated ARC-AGI-2 sample tasks pass 100% on train and test with reference synthesis code', () => {
  for (const task of SAMPLE_ARC_TASKS) {
    const report = verifyProgramOnTask(task.referenceCode, task);
    assert.equal(report.allPassed, true, `Expected all train pairs to pass for ${task.id}`);
    assert.equal(report.meanAccuracy, 100);
    task.test.forEach((testPair, idx) => {
      assert.ok(testPair.output, `Expected ground-truth output for ${task.id}`);
      const predicted = report.testPredictions[idx];
      assert.ok(predicted, `Expected test prediction for ${task.id}`);
      const cmp = compareGrids(predicted, testPair.output!);
      assert.equal(cmp.exactMatch, true, `Expected test prediction to match ground truth for ${task.id}`);
    });
  }
});

test('buildSubmissionPayload emits canonical pass@2 attempt_1 and attempt_2 structure', () => {
  const task = SAMPLE_ARC_TASKS[0];
  const state = createInitialAttemptState(task);
  const payload = buildSubmissionPayload([task], { [task.id]: state });
  assert.equal(Array.isArray(payload[task.id]), true);
  assert.equal(payload[task.id].length, task.test.length);
  assert.ok(validateArcGrid(payload[task.id][0].attempt_1));
  assert.ok(validateArcGrid(payload[task.id][0].attempt_2));
});
