import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeGridAndArgaToAsp,
  getSuggestedClingoStarter,
  parseClingoOutputGrid,
} from './clingoFacts';
import { SAMPLE_ARC_TASKS } from './sampleTasks';
import { verifyClingoProgramOnTask } from '../server/clingoRunner';

test('encodeGridAndArgaToAsp emits grid_size, cell, node, in_node, and structural edges', () => {
  const facts = encodeGridAndArgaToAsp(SAMPLE_ARC_TASKS[0].train[0].input, 4);
  assert.match(facts, /^grid_size\(5, 5\)\./m);
  assert.match(facts, /^cell\(0, 1, 2\)\./m);
  assert.match(facts, /^node\(obj_0,/m);
  assert.match(facts, /^edge\(.*aligned_col\)\./m);
  assert.doesNotMatch(facts, /same_color/);
});

test('parseClingoOutputGrid respects out_size and out(R,C,Color) atoms', () => {
  const grid = parseClingoOutputGrid(
    ['out_size(2, 3)', 'out(0, 1, 4)', 'out(1, 2, 7)'],
    5,
    5
  );
  assert.deepEqual(grid, [
    [0, 4, 0],
    [0, 0, 7],
  ]);
});

test('real Clingo ASP solver passes gravity_stack_01 and ray_connect_05 100% natively', async () => {
  const gravityTask = SAMPLE_ARC_TASKS.find((t) => t.id === 'gravity_stack_01')!;
  const gravityRes = await verifyClingoProgramOnTask({
    lpCode: getSuggestedClingoStarter('gravity_down'),
    task: gravityTask,
    connectivity: 4,
  });
  assert.equal(gravityRes.report.allPassed, true);
  assert.equal(gravityRes.report.passedCount, gravityTask.train.length);
  assert.ok(gravityRes.solverVersion.includes('clingo'));

  const rayTask = SAMPLE_ARC_TASKS.find((t) => t.id === 'ray_connect_05')!;
  const rayRes = await verifyClingoProgramOnTask({
    lpCode: getSuggestedClingoStarter('aligned_marker_bridge'),
    task: rayTask,
    connectivity: 4,
  });
  assert.equal(rayRes.report.allPassed, true);
  assert.equal(rayRes.report.passedCount, rayTask.train.length);
});
