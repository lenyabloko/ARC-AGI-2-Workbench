import { extractArgaGraph } from './arga';
import { verifyProgramOnTask } from './engine';
import {
  ArcGrid,
  ArcTask,
  ArgaEdge,
  ArgaEdgeRelation,
  ArgaGraphSummary,
  VerificationReport,
} from './types';

export interface DeterministicSolverMatch {
  ruleId: string;
  ruleName: string;
  hypothesis: string;
  observations: string[];
  code: string;
  usedRelations: ArgaEdgeRelation[];
  selectUsedEdges: (graph: ArgaGraphSummary, grid: ArcGrid) => ArgaEdge[];
  verification: VerificationReport;
}

interface CandidateRule {
  ruleId: string;
  ruleName: string;
  hypothesis: string;
  observations: string[];
  code: string;
  usedRelations: ArgaEdgeRelation[];
  selectUsedEdges: (graph: ArgaGraphSummary, grid: ArcGrid) => ArgaEdge[];
}

function sameShape(a: ArcGrid, b: ArcGrid): boolean {
  return a.length === b.length && (a[0]?.length ?? 0) === (b[0]?.length ?? 0);
}

function getAllTrainPairsValid(task: ArcTask): boolean {
  return task.train.length > 0 && task.train.every((p) => Boolean(p.output));
}

function buildGravityCandidate(direction: 'down' | 'up' | 'left' | 'right'): CandidateRule {
  const isVertical = direction === 'down' || direction === 'up';
  const usedRelations: ArgaEdgeRelation[] = isVertical ? ['aligned_col'] : ['aligned_row'];

  let code = '';
  if (direction === 'down') {
    code = `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = createGrid(rows, cols, 0);
  for (let c = 0; c < cols; c++) {
    const vals = [];
    for (let r = 0; r < rows; r++) if (grid[r][c] !== 0) vals.push(grid[r][c]);
    let w = rows - 1;
    for (let i = vals.length - 1; i >= 0; i--) out[w--][c] = vals[i];
  }
  return out;
}`;
  } else if (direction === 'up') {
    code = `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = createGrid(rows, cols, 0);
  for (let c = 0; c < cols; c++) {
    let w = 0;
    for (let r = 0; r < rows; r++) if (grid[r][c] !== 0) out[w++][c] = grid[r][c];
  }
  return out;
}`;
  } else if (direction === 'left') {
    code = `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = createGrid(rows, cols, 0);
  for (let r = 0; r < rows; r++) {
    let w = 0;
    for (let c = 0; c < cols; c++) if (grid[r][c] !== 0) out[r][w++] = grid[r][c];
  }
  return out;
}`;
  } else {
    code = `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = createGrid(rows, cols, 0);
  for (let r = 0; r < rows; r++) {
    const vals = [];
    for (let c = 0; c < cols; c++) if (grid[r][c] !== 0) vals.push(grid[r][c]);
    let w = cols - 1;
    for (let i = vals.length - 1; i >= 0; i--) out[r][w--] = vals[i];
  }
  return out;
}`;
  }

  return {
    ruleId: `gravity_${direction}`,
    ruleName: `Gravity (${direction})`,
    hypothesis: `Compact all non-zero cells toward the ${direction} boundary independently along each ${
      isVertical ? 'column' : 'row'
    } while preserving relative order.`,
    observations: [
      `Grid dimensions are preserved across all training pairs.`,
      `Logical program depends strictly on ${
        isVertical ? 'aligned_col (per-column)' : 'aligned_row (per-row)'
      } ordering.`,
    ],
    code,
    usedRelations,
    selectUsedEdges: (graph) =>
      graph.edges.filter((e) => e.relation === (isVertical ? 'aligned_col' : 'aligned_row')),
  };
}

function buildMarkerBridgeCandidate(): CandidateRule {
  return {
    ruleId: 'aligned_marker_bridge',
    ruleName: 'Aligned Marker Line Bridge',
    hypothesis:
      'For every pair of same-colored non-zero cells aligned in the same row or column with only background (0) cells between them, fill the connecting segment with that color.',
    observations: [
      'Grid dimensions are preserved.',
      'Logical program scans aligned_row and aligned_col lines between matching-color markers separated only by zeros.',
    ],
    code: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = cloneGrid(grid);
  for (let r = 0; r < rows; r++) {
    for (let c1 = 0; c1 < cols; c1++) {
      const color = grid[r][c1];
      if (color === 0) continue;
      for (let c2 = c1 + 1; c2 < cols; c2++) {
        if (grid[r][c2] === color) {
          for (let c = c1 + 1; c < c2; c++) out[r][c] = color;
          break;
        } else if (grid[r][c2] !== 0) break;
      }
    }
  }
  for (let c = 0; c < cols; c++) {
    for (let r1 = 0; r1 < rows; r1++) {
      const color = grid[r1][c];
      if (color === 0) continue;
      for (let r2 = r1 + 1; r2 < rows; r2++) {
        if (grid[r2][c] === color) {
          for (let r = r1 + 1; r < r2; r++) out[r][c] = color;
          break;
        } else if (grid[r2][c] !== 0) break;
      }
    }
  }
  return out;
}`,
    usedRelations: ['aligned_row', 'aligned_col'],
    selectUsedEdges: (graph, grid) => {
      const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
      return graph.edges.filter((edge) => {
        if (edge.relation !== 'aligned_row' && edge.relation !== 'aligned_col') return false;
        const a = nodeById.get(edge.fromId);
        const b = nodeById.get(edge.toId);
        if (!a || !b || a.color !== b.color) return false;
        const color = a.color;
        if (edge.relation === 'aligned_row') {
          for (const [rA, cA] of a.cells) {
            for (const [rB, cB] of b.cells) {
              if (rA !== rB) continue;
              const start = Math.min(cA, cB);
              const end = Math.max(cA, cB);
              let clear = end - start > 1;
              for (let c = start + 1; c < end; c++) {
                if (grid[rA]?.[c] !== 0 && grid[rA]?.[c] !== color) {
                  clear = false;
                  break;
                }
              }
              if (clear) return true;
            }
          }
          return false;
        }
        for (const [rA, cA] of a.cells) {
          for (const [rB, cB] of b.cells) {
            if (cA !== cB) continue;
            const start = Math.min(rA, rB);
            const end = Math.max(rA, rB);
            let clear = end - start > 1;
            for (let r = start + 1; r < end; r++) {
              if (grid[r]?.[cA] !== 0 && grid[r]?.[cA] !== color) {
                clear = false;
                break;
              }
            }
            if (clear) return true;
          }
        }
        return false;
      });
    },
  };
}

function inferEnclosedCavityCandidate(task: ArcTask): CandidateRule | null {
  if (!task.train.every((p) => p.output && sameShape(p.input, p.output))) return null;

  let fillColor: number | null = null;
  for (const pair of task.train) {
    const inp = pair.input;
    const out = pair.output!;
    const rows = inp.length;
    const cols = inp[0].length;
    const reachable = Array.from({ length: rows }, () => Array(cols).fill(false));
    const q: Array<[number, number]> = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if ((r === 0 || r === rows - 1 || c === 0 || c === cols - 1) && inp[r][c] === 0) {
          reachable[r][c] = true;
          q.push([r, c]);
        }
      }
    }
    while (q.length > 0) {
      const [r, c] = q.shift()!;
      for (const [dr, dc] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !reachable[nr][nc] && inp[nr][nc] === 0) {
          reachable[nr][nc] = true;
          q.push([nr, nc]);
        }
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (inp[r][c] === 0 && !reachable[r][c] && out[r][c] !== 0) {
          if (fillColor === null) fillColor = out[r][c];
          else if (fillColor !== out[r][c]) return null;
        }
      }
    }
  }

  if (fillColor === null) return null;

  return {
    ruleId: `enclosed_cavity_fill_${fillColor}`,
    ruleName: 'Enclosed Cavity Flood Fill',
    hypothesis: `Find all background (0) cells unreachable from the grid boundary via 4-connected orthogonal moves through zeros and flood-fill those enclosed cavities with color ${fillColor}.`,
    observations: [
      'Background pockets isolated from the border by closed contours represent interior cavities.',
      'Uses topological containment / boundary enclosure rather than color matching.',
    ],
    code: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = cloneGrid(grid);
  const reachable = Array.from({ length: rows }, () => Array(cols).fill(false));
  const queue = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r === 0 || r === rows - 1 || c === 0 || c === cols - 1) && grid[r][c] === 0) {
        reachable[r][c] = true;
        queue.push([r, c]);
      }
    }
  }
  while (queue.length > 0) {
    const [r, c] = queue.shift();
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !reachable[nr][nc] && grid[nr][nc] === 0) {
        reachable[nr][nc] = true;
        queue.push([nr, nc]);
      }
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (out[r][c] === 0 && !reachable[r][c]) out[r][c] = ${fillColor};
    }
  }
  return out;
}`,
    usedRelations: ['contains'],
    selectUsedEdges: (graph) => graph.edges.filter((e) => e.relation === 'contains'),
  };
}

function inferContainedObjectRecolorCandidate(task: ArcTask, connectivity: 4 | 8): CandidateRule | null {
  if (!task.train.every((p) => p.output && sameShape(p.input, p.output))) return null;

  let targetColor: number | null = null;
  let sawContained = false;

  for (const pair of task.train) {
    const g = extractArgaGraph(pair.input, connectivity, 0);
    const containedIds = new Set(g.edges.filter((e) => e.relation === 'contains').map((e) => e.toId));
    if (containedIds.size === 0) continue;
    sawContained = true;
    const out = pair.output!;
    for (const node of g.nodes) {
      if (!containedIds.has(node.id)) continue;
      for (const [r, c] of node.cells) {
        const nextC = out[r][c];
        if (nextC === node.color) return null;
        if (targetColor === null) targetColor = nextC;
        else if (targetColor !== nextC) return null;
      }
    }
  }

  if (!sawContained || targetColor === null) return null;

  return {
    ruleId: `recolor_contained_${targetColor}`,
    ruleName: 'Recolor Contained Objects',
    hypothesis: `Recolor every ARGA object enclosed inside another object's bounding box (incoming 'contains' edge) to color ${targetColor}.`,
    observations: [
      'Uses strictly topological containment edges (contains) between outer frame and inner objects.',
    ],
    code: `function transform(grid) {
  const objs = extractObjects(grid, ${connectivity}, 0);
  let out = cloneGrid(grid);
  for (let i = 0; i < objs.length; i++) {
    const inner = objs[i];
    const isContained = objs.some((outer, j) =>
      i !== j &&
      outer.bbox.minR < inner.bbox.minR &&
      outer.bbox.maxR > inner.bbox.maxR &&
      outer.bbox.minC < inner.bbox.minC &&
      outer.bbox.maxC > inner.bbox.maxC
    );
    if (isContained) out = stampCells(out, inner.cells, ${targetColor});
  }
  return out;
}`,
    usedRelations: ['contains'],
    selectUsedEdges: (graph) => graph.edges.filter((e) => e.relation === 'contains'),
  };
}

function buildStaticCandidates(connectivity: 4 | 8): CandidateRule[] {
  const noEdges = (): ArgaEdge[] => [];

  return [
    buildGravityCandidate('down'),
    buildGravityCandidate('up'),
    buildGravityCandidate('left'),
    buildGravityCandidate('right'),
    buildMarkerBridgeCandidate(),
    {
      ruleId: 'crop_all_nonzero_bbox',
      ruleName: 'Active Bounding Box Crop',
      hypothesis:
        'Compute the tight bounding rectangle enclosing all non-zero cells across detected ARGA objects and crop the grid to that bounding box.',
      observations: [
        'Output size varies per input and matches the union bounding box of non-zero objects.',
        'Depends only on object bounding boxes; no inter-object edges are required.',
      ],
      code: `function transform(grid) {
  const objs = extractObjects(grid, ${connectivity}, 0);
  if (objs.length === 0) return [[0]];
  const bb = boundingBox(objs.flatMap(o => o.cells));
  return cropGrid(grid, bb.minR, bb.minC, bb.maxR, bb.maxC);
}`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'crop_largest_object_bbox',
      ruleName: 'Crop Largest Object',
      hypothesis:
        'Select the largest connected ARGA object by cell count and extract its bounding-box subgrid.',
      observations: ['Uses per-node size ranking and bounding box; no inter-object edges required.'],
      code: `function transform(grid) {
  const objs = extractObjects(grid, ${connectivity}, 0);
  if (objs.length === 0) return [[0]];
  const best = [...objs].sort((a, b) => b.size - a.size)[0];
  const sub = createGrid(best.bbox.height, best.bbox.width, 0);
  for (const [r, c] of best.cells) sub[r - best.bbox.minR][c - best.bbox.minC] = best.color;
  return sub;
}`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'quadrant_reflection_2x2',
      ruleName: 'Four-Way Quadrant Reflection',
      hypothesis:
        'Construct a (2H)x(2W) grid with the original in top-left, flipH in top-right, flipV in bottom-left, and flipH(flipV) in bottom-right.',
      observations: ['Output dimensions are exactly 2x input height and 2x input width.'],
      code: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = createGrid(rows * 2, cols * 2, 0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = grid[r][c];
      out[r][c] = v;
      out[r][cols * 2 - 1 - c] = v;
      out[rows * 2 - 1 - r][c] = v;
      out[rows * 2 - 1 - r][cols * 2 - 1 - c] = v;
    }
  }
  return out;
}`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'kronecker_self_tile',
      ruleName: 'Self-Similar Kronecker Tiling',
      hypothesis:
        'Expand an HxW grid to (H*H)x(W*W) by stamping a copy of the input grid at every non-zero cell block (r, c).',
      observations: ['Output dimensions equal input dimensions squared (H^2 x W^2).'],
      code: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = createGrid(rows * rows, cols * cols, 0);
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      if (grid[br][bc] !== 0) {
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) out[br * rows + r][bc * cols + c] = grid[r][c];
        }
      }
    }
  }
  return out;
}`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'rotate_90_cw',
      ruleName: 'Rotate 90° Clockwise',
      hypothesis: 'Rotate the entire grid 90 degrees clockwise.',
      observations: ['Global rigid rotation transform; no object edges required.'],
      code: `function transform(grid) { return rotate90(grid); }`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'rotate_180',
      ruleName: 'Rotate 180°',
      hypothesis: 'Rotate the entire grid 180 degrees.',
      observations: ['Global rigid rotation transform; no object edges required.'],
      code: `function transform(grid) { return rotate90(rotate90(grid)); }`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'rotate_270_cw',
      ruleName: 'Rotate 270° Clockwise',
      hypothesis: 'Rotate the entire grid 270 degrees clockwise (90° counter-clockwise).',
      observations: ['Global rigid rotation transform; no object edges required.'],
      code: `function transform(grid) { return rotate90(rotate90(rotate90(grid))); }`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'flip_horizontal',
      ruleName: 'Horizontal Mirror',
      hypothesis: 'Mirror the grid horizontally across its vertical center axis.',
      observations: ['Global reflection transform; no object edges required.'],
      code: `function transform(grid) { return flipH(grid); }`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'flip_vertical',
      ruleName: 'Vertical Mirror',
      hypothesis: 'Mirror the grid vertically across its horizontal center axis.',
      observations: ['Global reflection transform; no object edges required.'],
      code: `function transform(grid) { return flipV(grid); }`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
    {
      ruleId: 'keep_largest_object_in_place',
      ruleName: 'Keep Largest Object Only',
      hypothesis:
        'Retain only the largest connected non-background ARGA object and clear all smaller components to 0.',
      observations: ['Filters ARGA objects by node size; no inter-object edges required.'],
      code: `function transform(grid) {
  const objs = extractObjects(grid, ${connectivity}, 0);
  if (objs.length === 0) return cloneGrid(grid);
  const best = [...objs].sort((a, b) => b.size - a.size)[0];
  return stampCells(createGrid(grid.length, grid[0].length, 0), best.cells, best.color);
}`,
      usedRelations: [],
      selectUsedEdges: noEdges,
    },
  ];
}

function inferGlobalColorMapCandidate(task: ArcTask): CandidateRule | null {
  if (!task.train.every((p) => p.output && sameShape(p.input, p.output))) return null;
  const colorMap = new Map<number, number>();
  let changed = false;

  for (const pair of task.train) {
    const inp = pair.input;
    const out = pair.output!;
    for (let r = 0; r < inp.length; r++) {
      for (let c = 0; c < inp[0].length; c++) {
        const src = inp[r][c];
        const dst = out[r][c];
        if (src !== dst) changed = true;
        const prev = colorMap.get(src);
        if (prev !== undefined && prev !== dst) return null;
        colorMap.set(src, dst);
      }
    }
  }
  if (!changed) return null;

  const entries = Array.from(colorMap.entries())
    .filter(([k, v]) => k !== v)
    .sort((a, b) => a[0] - b[0]);
  const mapObjLiteral = `{${entries.map(([k, v]) => `${k}:${v}`).join(',')}}`;

  return {
    ruleId: 'global_color_remap',
    ruleName: 'Deterministic Color Mapping',
    hypothesis: `Apply a consistent cell-wise color substitution (${entries
      .map(([k, v]) => `${k}->${v}`)
      .join(', ')}) across the grid.`,
    observations: ['Inferred 1:1 color mapping verified across every cell of all training pairs.'],
    code: `function transform(grid) {
  const cmap = ${mapObjLiteral};
  return grid.map(row => row.map(v => (v in cmap ? cmap[v] : v)));
}`,
    usedRelations: [],
    selectUsedEdges: () => [],
  };
}

function inferDividerSplitOverlayCandidate(task: ArcTask): CandidateRule | null {
  const firstIn = task.train[0]?.input;
  const firstOut = task.train[0]?.output;
  if (!firstIn || !firstOut) return null;

  const findVerticalSepCol = (g: ArcGrid): number => {
    const rows = g.length;
    const cols = g[0].length;
    for (let c = 1; c < cols - 1; c++) {
      const val = g[0][c];
      if (val === 0) continue;
      let uniform = true;
      for (let r = 1; r < rows; r++) {
        if (g[r][c] !== val) {
          uniform = false;
          break;
        }
      }
      if (uniform && c === cols - 1 - c) return c;
    }
    return -1;
  };

  const sepC = findVerticalSepCol(firstIn);
  if (sepC <= 0 || firstOut.length !== firstIn.length || firstOut[0]?.length !== sepC) {
    return null;
  }

  for (const mode of ['or_same', 'both_nonzero', 'xor'] as const) {
    let fillColor: number | null = null;
    let ok = true;
    for (const pair of task.train) {
      const g = pair.input;
      const out = pair.output!;
      const cSep = findVerticalSepCol(g);
      if (cSep <= 0 || out.length !== g.length || out[0]?.length !== cSep) {
        ok = false;
        break;
      }
      for (let r = 0; r < g.length && ok; r++) {
        for (let c = 0; c < cSep; c++) {
          const left = g[r][c] !== 0;
          const right = g[r][cSep + 1 + c] !== 0;
          const active =
            mode === 'or_same' ? left || right : mode === 'both_nonzero' ? left && right : left !== right;
          if (!active) {
            if (out[r][c] !== 0) {
              ok = false;
              break;
            }
          } else if (out[r][c] === 0) {
            ok = false;
            break;
          } else {
            if (fillColor === null) fillColor = out[r][c];
            else if (fillColor !== out[r][c]) {
              // allow preserving input color when mode is or_same/xor
              fillColor = -1;
            }
          }
        }
      }
      if (!ok) break;
    }
    if (!ok || fillColor === null || fillColor === -1) continue;

    const opExpr =
      mode === 'or_same'
        ? 'left || right'
        : mode === 'both_nonzero'
        ? 'left && right'
        : 'left !== right';

    return {
      ruleId: `vertical_divider_${mode}`,
      ruleName: `Vertical Divider Overlay (${mode.toUpperCase()})`,
      hypothesis: `Split the grid at the central uniform vertical divider column and combine the left and right halves using boolean ${mode} with output color ${fillColor}.`,
      observations: ['Uses partition symmetry across central divider column; no object edges needed.'],
      code: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const sep = Math.floor(cols / 2);
  const out = createGrid(rows, sep, 0);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < sep; c++) {
      const left = grid[r][c] !== 0;
      const right = grid[r][sep + 1 + c] !== 0;
      if (${opExpr}) out[r][c] = ${fillColor};
    }
  }
  return out;
}`,
      usedRelations: [],
      selectUsedEdges: () => [],
    };
  }
  return null;
}

export function runDeterministicSolver(
  task: ArcTask,
  connectivity: 4 | 8 = 4
): DeterministicSolverMatch | null {
  if (!getAllTrainPairsValid(task)) return null;

  const candidates: CandidateRule[] = [];
  const cavity = inferEnclosedCavityCandidate(task);
  if (cavity) candidates.push(cavity);
  const containedRecolor = inferContainedObjectRecolorCandidate(task, connectivity);
  if (containedRecolor) candidates.push(containedRecolor);
  const divider = inferDividerSplitOverlayCandidate(task);
  if (divider) candidates.push(divider);
  const colorMap = inferGlobalColorMapCandidate(task);
  if (colorMap) candidates.push(colorMap);
  candidates.push(...buildStaticCandidates(connectivity));

  for (const candidate of candidates) {
    const verification = verifyProgramOnTask(candidate.code, task);
    if (verification.allPassed) {
      return {
        ...candidate,
        verification,
      };
    }
  }

  return null;
}

export function getEdgeKey(edge: ArgaEdge): string {
  return `${edge.fromId}|${edge.relation}|${edge.toId}`;
}
