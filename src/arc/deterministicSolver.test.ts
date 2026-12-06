import assert from 'node:assert/strict';
import test from 'node:test';
import { extractArgaGraph } from './arga';
import { runDeterministicSolver } from './deterministicSolver';
import { SAMPLE_ARC_TASKS } from './sampleTasks';
import { ArcTask } from './types';

test('deterministic solver solves all 6 curated ARC tasks locally with 0 API calls', () => {
  for (const sample of SAMPLE_ARC_TASKS) {
    const match = runDeterministicSolver(sample, 4);
    assert.ok(match, `Expected local deterministic solver to solve ${sample.id}`);
    assert.equal(match.verification.allPassed, true);
    assert.equal(match.verification.meanAccuracy, 100);
  }
});

test('gravity_stack_01 deterministic program reports only aligned_col edges (no same_color or aligned_row)', () => {
  const gravityTask = SAMPLE_ARC_TASKS.find((t) => t.id === 'gravity_stack_01')!;
  const match = runDeterministicSolver(gravityTask, 4)!;
  assert.equal(match.ruleId, 'gravity_down');

  const grid = gravityTask.train[0].input;
  const graph = extractArgaGraph(grid, 4, 0);
  const used = match.selectUsedEdges(graph, grid);

  assert.ok(used.length > 0, 'Expected aligned_col edges for gravity compaction');
  assert.ok(
    used.every((e) => e.relation === 'aligned_col'),
    'Gravity down program must only expose aligned_col edges'
  );
  assert.equal(
    used.some((e) => e.relation === 'same_color' || e.relation === 'same_shape'),
    false
  );
});

test('ray_connect_05 deterministic program shows only aligned edges between actual matching-color bridges', () => {
  const rayTask = SAMPLE_ARC_TASKS.find((t) => t.id === 'ray_connect_05')!;
  const match = runDeterministicSolver(rayTask, 4)!;
  assert.equal(match.ruleId, 'aligned_marker_bridge');

  const grid = rayTask.train[0].input;
  const graph = extractArgaGraph(grid, 4, 0);
  const used = match.selectUsedEdges(graph, grid);

  // Pair 1 input has 3 bridging pairs: red top row, blue bottom row, green left col
  assert.equal(used.length, 3);
  assert.ok(used.every((e) => e.relation === 'aligned_row' || e.relation === 'aligned_col'));
});

test('deterministic solver infers enclosed containment recolor using strictly contains edges', () => {
  const task: ArcTask = {
    id: 'test_contained_recolor',
    title: 'Recolor inner object',
    source: 'local',
    train: [
      {
        input: [
          [1, 1, 1, 1, 1],
          [1, 0, 0, 0, 1],
          [1, 0, 2, 0, 1],
          [1, 0, 0, 0, 1],
          [1, 1, 1, 1, 1],
        ],
        output: [
          [1, 1, 1, 1, 1],
          [1, 0, 0, 0, 1],
          [1, 0, 7, 0, 1],
          [1, 0, 0, 0, 1],
          [1, 1, 1, 1, 1],
        ],
      },
    ],
    test: [
      {
        input: [
          [3, 3, 3, 3, 3],
          [3, 0, 0, 0, 3],
          [3, 0, 4, 0, 3],
          [3, 0, 0, 0, 3],
          [3, 3, 3, 3, 3],
        ],
      },
    ],
  };

  const match = runDeterministicSolver(task, 4)!;
  assert.equal(match.ruleId, 'recolor_contained_7');
  assert.equal(match.verification.testPredictions[0]?.[2]?.[2], 7);
  const graph = extractArgaGraph(task.train[0].input, 4, 0);
  const used = match.selectUsedEdges(graph, task.train[0].input);
  assert.equal(used.length, 1);
  assert.equal(used[0].relation, 'contains');
});
