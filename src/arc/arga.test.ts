import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArgaGraph, formatArgaGraphForPrompt, formatIpynbAsReadableText } from './arga';
import { verifyProgramOnTask } from './engine';
import { SAMPLE_ARC_TASKS } from './sampleTasks';

test('extractArgaGraph detects connected object nodes, bounding boxes, and containment/alignment edges', () => {
  const grid = [
    [2, 2, 2, 2, 2],
    [2, 0, 0, 0, 2],
    [2, 0, 4, 0, 2],
    [2, 0, 0, 0, 2],
    [2, 2, 2, 2, 2],
  ];
  const graph = extractArgaGraph(grid, 4, 0);
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.nodes[0].color, 2);
  assert.equal(graph.nodes[0].size, 16);
  assert.equal(graph.nodes[1].color, 4);
  assert.equal(graph.nodes[1].size, 1);

  const containsEdge = graph.edges.find(
    (e) => e.fromId === 'obj_0' && e.toId === 'obj_1' && e.relation === 'contains'
  );
  assert.ok(containsEdge, 'Expected outer frame obj_0 to contain inner dot obj_1');

  const promptSummary = formatArgaGraphForPrompt(graph);
  assert.ok(promptSummary.includes('ARGA Graph (4-conn, 5x5)'));
  assert.ok(promptSummary.includes('contains'));
});

test('extractArgaGraph distinguishes 4-connected vs 8-connected diagonal objects', () => {
  const diag = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const fourConn = extractArgaGraph(diag, 4, 0);
  assert.equal(fourConn.nodes.length, 3);
  assert.equal(
    fourConn.edges.some((e) => e.relation === 'same_shape'),
    false,
    'Single-cell dots should not emit trivial same_shape edges'
  );
  assert.equal(extractArgaGraph(diag, 8, 0).nodes.length, 1);

  const multiCell = [
    [2, 2, 0, 3, 3],
    [2, 0, 0, 3, 0],
  ];
  const multiGraph = extractArgaGraph(multiCell, 4, 0);
  assert.equal(
    multiGraph.edges.some((e) => e.relation === 'same_shape'),
    true,
    'Multi-cell congruent shapes should still emit same_shape edges'
  );
});

test('ARGA runtime helpers inside executeTransformCode solve bounding-box crop task cleanly', () => {
  const cropTask = SAMPLE_ARC_TASKS.find((t) => t.id === 'border_extract_06')!;
  const argaCode = `function transform(grid) {
    const objs = extractObjects(grid, 8, 0);
    const allCells = objs.flatMap(o => o.cells);
    const bb = boundingBox(allCells);
    return cropGrid(grid, bb.minR, bb.minC, bb.maxR, bb.maxC);
  }`;
  const report = verifyProgramOnTask(argaCode, cropTask);
  assert.equal(report.allPassed, true);
  assert.equal(report.meanAccuracy, 100);
});

test('formatIpynbAsReadableText formats Jupyter notebook cells into readable code and markdown', () => {
  const nb = JSON.stringify({
    cells: [
      { cell_type: 'markdown', source: ['# ARGA Demo'] },
      { cell_type: 'code', source: ['def solve(g):\n', '    return g'] },
    ],
  });
  const formatted = formatIpynbAsReadableText(nb);
  assert.ok(formatted.includes('Cell 1 (Markdown)'));
  assert.ok(formatted.includes('# ARGA Demo'));
  assert.ok(formatted.includes('Cell 2 (Code)'));
  assert.ok(formatted.includes('def solve(g):'));
});
