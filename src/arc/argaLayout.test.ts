import assert from 'node:assert/strict';
import test from 'node:test';
import { extractArgaGraph } from './arga';
import { computeArgaGraphLayout, filterArgaEdges } from './argaLayout';

test('computeArgaGraphLayout preserves spatial ordering and separates overlapping centroids', () => {
  // Concentric frame (obj_0) surrounding inner dot (obj_1) + separate right-side bar (obj_2)
  const grid = [
    [1, 1, 1, 1, 1, 0, 2],
    [1, 0, 0, 0, 1, 0, 2],
    [1, 0, 3, 0, 1, 0, 2],
    [1, 0, 0, 0, 1, 0, 2],
    [1, 1, 1, 1, 1, 0, 2],
  ];
  const graph = extractArgaGraph(grid, 4, 0);
  const layout = computeArgaGraphLayout(graph, { edgeFilter: 'topo' });

  assert.equal(layout.nodes.length, 3);
  assert.equal(layout.truncatedNodeCount, 0);

  // Every pair of nodes must be separated cleanly without overlapping circles
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      const a = layout.nodes[i];
      const b = layout.nodes[j];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      assert.ok(
        dist >= a.radius + b.radius + 4,
        `Nodes ${a.node.id} and ${b.node.id} overlapped (dist=${dist.toFixed(1)})`
      );
    }
  }

  // Right-side object (col 6) should stay to the right of left-side frame (cols 0..4)
  const frame = layout.nodes.find((n) => n.node.color === 1)!;
  const bar = layout.nodes.find((n) => n.node.color === 2)!;
  assert.ok(bar.x > frame.x, 'Expected right-side grid object to remain right of left frame');

  // Containment edge should be marked directed
  const containsEdge = layout.edges.find((e) => e.edge.relation === 'contains');
  assert.ok(containsEdge, 'Expected directed contains edge in topo mode');
  assert.equal(containsEdge.directed, true);
});

test('filterArgaEdges respects relation categories cleanly', () => {
  const sampleEdges = [
    { fromId: 'obj_0', toId: 'obj_1', relation: 'contains' as const },
    { fromId: 'obj_0', toId: 'obj_2', relation: 'aligned_row' as const },
    { fromId: 'obj_1', toId: 'obj_2', relation: 'same_color' as const },
    { fromId: 'obj_0', toId: 'obj_3', relation: 'aligned_col' as const },
  ];

  assert.equal(filterArgaEdges(sampleEdges, 'topo', 4).length, 1);
  assert.equal(filterArgaEdges(sampleEdges, 'align', 4).length, 2);
  assert.equal(filterArgaEdges(sampleEdges, 'match', 4).length, 1);
  // key and fallback program modes omit non-essential same_color edges
  assert.equal(filterArgaEdges(sampleEdges, 'key', 4).length, 3);
  assert.equal(filterArgaEdges(sampleEdges, 'program', 4).length, 3);
  // explicit solver edges override strictly
  assert.equal(
    filterArgaEdges(sampleEdges, 'program', 4, [sampleEdges[3]]).length,
    1
  );
  assert.equal(filterArgaEdges(sampleEdges, 'all', 4).length, 4);
});
