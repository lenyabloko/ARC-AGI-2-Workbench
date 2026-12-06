import { extractArgaGraph } from './arga';
import { ArcGrid } from './types';

export const DEFAULT_CLINGO_PROGRAM = `% Potassco Clingo (.lp) — ARGA Answer Set Program
% Input facts provided automatically per grid:
%   grid_size(Rows, Cols).
%   cell(R, C, Color).
%   node(Id, Color, Size, MinR, MinC, MaxR, MaxC, Border01, Rect01).
%   in_node(R, C, Id).
%   edge(FromId, ToId, Relation).   % contains | adjacent | aligned_row | aligned_col | same_shape
%
% Output predicates (default output size = input grid_size):
%   out_size(Rows, Cols).           % optional if output dimensions differ
%   out(R, C, Color).               % non-zero defaults to 0 where omitted

out(R, C, Col) :- cell(R, C, Col).
`;

export function encodeGridAndArgaToAsp(grid: ArcGrid, connectivity: 4 | 8 = 4): string {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const graph = extractArgaGraph(grid, connectivity, 0);

  const lines: string[] = [`grid_size(${rows}, ${cols}).`];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      lines.push(`cell(${r}, ${c}, ${grid[r][c]}).`);
    }
  }

  for (const node of graph.nodes) {
    lines.push(
      `node(${node.id}, ${node.color}, ${node.size}, ${node.bbox.minR}, ${node.bbox.minC}, ${node.bbox.maxR}, ${node.bbox.maxC}, ${node.touchesBorder ? 1 : 0}, ${node.isRectangular ? 1 : 0}).`
    );
    for (const [r, c] of node.cells) {
      lines.push(`in_node(${r}, ${c}, ${node.id}).`);
    }
  }

  for (const edge of graph.edges) {
    if (edge.relation === 'same_color') continue;
    lines.push(`edge(${edge.fromId}, ${edge.toId}, ${edge.relation}).`);
  }

  return lines.join('\n');
}

export function parseClingoOutputGrid(
  atoms: string[],
  fallbackRows: number,
  fallbackCols: number
): ArcGrid {
  let rows = fallbackRows;
  let cols = fallbackCols;

  for (const atom of atoms) {
    const sizeMatch = atom.match(/^out_size\(\s*(\d+)\s*,\s*(\d+)\s*\)$/);
    if (sizeMatch) {
      const r = Number(sizeMatch[1]);
      const c = Number(sizeMatch[2]);
      if (r >= 1 && r <= 30 && c >= 1 && c <= 30) {
        rows = r;
        cols = c;
      }
    }
  }

  const outGrid: ArcGrid = Array.from({ length: rows }, () => Array(cols).fill(0));

  for (const atom of atoms) {
    const outMatch = atom.match(/^out\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
    if (!outMatch) continue;
    const r = Number(outMatch[1]);
    const c = Number(outMatch[2]);
    const color = Number(outMatch[3]);
    if (r >= 0 && r < rows && c >= 0 && c < cols && color >= 0 && color <= 9) {
      outGrid[r][c] = color;
    }
  }

  return outGrid;
}

export function getSuggestedClingoStarter(ruleId?: string): string {
  switch (ruleId) {
    case 'gravity_down':
      return `% Native Clingo (.lp) — Gravity Compaction (Down) over aligned_col nodes
below_count(R, C, K) :-
  cell(R, C, Col), Col != 0,
  K = #count { R2 : cell(R2, C, Col2), Col2 != 0, R2 > R }.

out(Rows - 1 - K, C, Col) :-
  grid_size(Rows, _),
  cell(R, C, Col), Col != 0,
  below_count(R, C, K).
`;
    case 'aligned_marker_bridge':
      return `% Native Clingo (.lp) — Matching Marker Bridge over aligned_row / aligned_col edges
bridge_row(R, C1, C2, Col) :-
  edge(A, B, aligned_row),
  node(A, Col, _, R, C1, R, C1, _, _),
  node(B, Col, _, R, C2, R, C2, _, _),
  C1 < C2.

bridge_col(C, R1, R2, Col) :-
  edge(A, B, aligned_col),
  node(A, Col, _, R1, C, R1, C, _, _),
  node(B, Col, _, R2, C, R2, C, _, _),
  R1 < R2.

bridged(R, C, Col) :- bridge_row(R, C1, C2, Col), C = C1..C2.
bridged(R, C, Col) :- bridge_col(C, R1, R2, Col), R = R1..R2.

out(R, C, Col) :- bridged(R, C, Col).
out(R, C, Col) :- cell(R, C, Col), Col != 0, not bridged(R, C, _).
`;
    case 'enclosed_cavity_fill':
      return `% Native Clingo (.lp) — Topological Enclosed Cavity Fill
adj(0, 1; 0, -1; 1, 0; -1, 0).

ext_zero(R, C) :- cell(R, C, 0), grid_size(Rows, Cols), R = 0.
ext_zero(R, C) :- cell(R, C, 0), grid_size(Rows, Cols), R = Rows - 1.
ext_zero(R, C) :- cell(R, C, 0), grid_size(Rows, Cols), C = 0.
ext_zero(R, C) :- cell(R, C, 0), grid_size(Rows, Cols), C = Cols - 1.
ext_zero(R2, C2) :- ext_zero(R1, C1), adj(DR, DC), R2 = R1 + DR, C2 = C1 + DC, cell(R2, C2, 0).

enclosed(R, C) :- cell(R, C, 0), not ext_zero(R, C).
fill_color(4).

out(R, C, Col) :- cell(R, C, Col), Col != 0.
out(R, C, FC) :- enclosed(R, C), fill_color(FC).
`;
    case 'rotate_cw_90':
      return `% Native Clingo (.lp) — Clockwise 90-Degree Rotation
out_size(Cols, Rows) :- grid_size(Rows, Cols).
out(C, Rows - 1 - R, Col) :- grid_size(Rows, _), cell(R, C, Col), Col != 0.
`;
    case 'flip_horizontal':
      return `% Native Clingo (.lp) — Horizontal Reflection
out(R, Cols - 1 - C, Col) :- grid_size(_, Cols), cell(R, C, Col), Col != 0.
`;
    case 'flip_vertical':
      return `% Native Clingo (.lp) — Vertical Reflection
out(Rows - 1 - R, C, Col) :- grid_size(Rows, _), cell(R, C, Col), Col != 0.
`;
    default:
      return DEFAULT_CLINGO_PROGRAM;
  }
}
