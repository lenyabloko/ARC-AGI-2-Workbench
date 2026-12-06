import { ArcGrid, ArgaEdge, ArgaGraphSummary, ArgaNode } from './types';

function normalizedShapeKey(node: ArgaNode): string {
  const { minR, minC } = node.bbox;
  return node.cells
    .map(([r, c]) => `${r - minR},${c - minC}`)
    .sort()
    .join(';');
}

export function extractArgaGraph(
  grid: ArcGrid,
  connectivity: 4 | 8 = 4,
  ignoreColor = 0
): ArgaGraphSummary {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
  const nodes: ArgaNode[] = [];

  const dirs4: Array<[number, number]> = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];
  const dirs8: Array<[number, number]> = [
    ...dirs4,
    [-1, -1],
    [-1, 1],
    [1, -1],
    [1, 1],
  ];
  const dirs = connectivity === 8 ? dirs8 : dirs4;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const color = grid[r][c];
      if (visited[r][c] || color === ignoreColor) continue;

      const queue: Array<[number, number]> = [[r, c]];
      visited[r][c] = true;
      const cells: Array<[number, number]> = [];
      let minR = r;
      let maxR = r;
      let minC = c;
      let maxC = c;
      let touchesBorder = false;

      while (queue.length > 0) {
        const [cr, cc] = queue.shift()!;
        cells.push([cr, cc]);
        if (cr < minR) minR = cr;
        if (cr > maxR) maxR = cr;
        if (cc < minC) minC = cc;
        if (cc > maxC) maxC = cc;
        if (cr === 0 || cr === rows - 1 || cc === 0 || cc === cols - 1) {
          touchesBorder = true;
        }

        for (const [dr, dc] of dirs) {
          const nr = cr + dr;
          const nc = cc + dc;
          if (
            nr >= 0 &&
            nr < rows &&
            nc >= 0 &&
            nc < cols &&
            !visited[nr][nc] &&
            grid[nr][nc] === color
          ) {
            visited[nr][nc] = true;
            queue.push([nr, nc]);
          }
        }
      }

      const width = maxC - minC + 1;
      const height = maxR - minR + 1;
      nodes.push({
        id: `obj_${nodes.length}`,
        color,
        size: cells.length,
        bbox: { minR, minC, maxR, maxC, width, height },
        cells,
        touchesBorder,
        isRectangular: cells.length === width * height,
      });
    }
  }

  const edges: ArgaEdge[] = [];
  const shapeKeys = nodes.map(normalizedShapeKey);
  const cellSets = nodes.map((n) => new Set(n.cells.map(([r, c]) => `${r},${c}`)));

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];

      if (a.color === b.color) {
        edges.push({ fromId: a.id, toId: b.id, relation: 'same_color' });
      }
      if (a.size > 1 && a.size === b.size && shapeKeys[i] === shapeKeys[j]) {
        edges.push({ fromId: a.id, toId: b.id, relation: 'same_shape' });
      }
      if (a.bbox.minR <= b.bbox.maxR && b.bbox.minR <= a.bbox.maxR) {
        edges.push({ fromId: a.id, toId: b.id, relation: 'aligned_row' });
      }
      if (a.bbox.minC <= b.bbox.maxC && b.bbox.minC <= a.bbox.maxC) {
        edges.push({ fromId: a.id, toId: b.id, relation: 'aligned_col' });
      }

      const aContainsB =
        a.bbox.minR < b.bbox.minR &&
        a.bbox.maxR > b.bbox.maxR &&
        a.bbox.minC < b.bbox.minC &&
        a.bbox.maxC > b.bbox.maxC;
      const bContainsA =
        b.bbox.minR < a.bbox.minR &&
        b.bbox.maxR > a.bbox.maxR &&
        b.bbox.minC < a.bbox.minC &&
        b.bbox.maxC > a.bbox.maxC;
      if (aContainsB) {
        edges.push({ fromId: a.id, toId: b.id, relation: 'contains' });
      } else if (bContainsA) {
        edges.push({ fromId: b.id, toId: a.id, relation: 'contains' });
      }

      let isAdj = false;
      for (const [r, c] of a.cells) {
        for (const [dr, dc] of dirs4) {
          if (cellSets[j].has(`${r + dr},${c + dc}`)) {
            isAdj = true;
            break;
          }
        }
        if (isAdj) break;
      }
      if (isAdj) {
        edges.push({ fromId: a.id, toId: b.id, relation: 'adjacent' });
      }
    }
  }

  const relationRank: Record<ArgaEdge['relation'], number> = {
    contains: 0,
    adjacent: 1,
    aligned_col: 2,
    aligned_row: 3,
    same_shape: 4,
    same_color: 5,
  };
  edges.sort((a, b) => relationRank[a.relation] - relationRank[b.relation]);

  const invariants: string[] = [];
  const colors = Array.from(new Set(nodes.map((n) => n.color))).sort((x, y) => x - y);
  invariants.push(
    `${nodes.length} object${nodes.length === 1 ? '' : 's'} (${connectivity}-connected${
      colors.length > 0 ? `, colors: ${colors.join(', ')}` : ''
    })`
  );
  if (nodes.length > 0) {
    const largest = [...nodes].sort((x, y) => y.size - x.size)[0];
    invariants.push(
      `Largest: ${largest.id} (color ${largest.color}, ${largest.size} cells, ${largest.bbox.height}x${largest.bbox.width})`
    );
    const rectCount = nodes.filter((n) => n.isRectangular).length;
    if (rectCount > 0) {
      invariants.push(`${rectCount}/${nodes.length} rectangular components`);
    }
    const containedCount = edges.filter((e) => e.relation === 'contains').length;
    if (containedCount > 0) {
      invariants.push(`${containedCount} containment relation${containedCount === 1 ? '' : 's'}`);
    }
  }

  return {
    connectivity,
    rows,
    cols,
    nodes,
    edges,
    invariants,
  };
}

export function formatArgaGraphForPrompt(summary: ArgaGraphSummary): string {
  const nodeLines = summary.nodes
    .slice(0, 24)
    .map(
      (n) =>
        `  - ${n.id}: color=${n.color}, size=${n.size}, bbox=[r${n.bbox.minR}..${n.bbox.maxR}, c${n.bbox.minC}..${n.bbox.maxC}] (${n.bbox.height}x${n.bbox.width}), rect=${n.isRectangular}, border=${n.touchesBorder}`
    )
    .join('\n');

  const edgeLines = summary.edges
    .filter((e) => e.relation !== 'same_color')
    .slice(0, 30)
    .map((e) => `  - ${e.fromId} --[${e.relation}]--> ${e.toId}`)
    .join('\n');

  return `ARGA Graph (${summary.connectivity}-conn, ${summary.rows}x${summary.cols}): ${summary.invariants.join(' | ')}
Nodes (${summary.nodes.length}):
${nodeLines || '  (none)'}
Edges (${summary.edges.length}):
${edgeLines || '  (none)'}`;
}

export function formatIpynbAsReadableText(rawText: string): string {
  try {
    const parsed = JSON.parse(rawText) as {
      cells?: Array<{ cell_type?: string; source?: string | string[] }>;
    };
    if (!Array.isArray(parsed.cells)) return rawText;
    return parsed.cells
      .map((cell, idx) => {
        const src = Array.isArray(cell.source) ? cell.source.join('') : cell.source ?? '';
        const kind = cell.cell_type === 'markdown' ? 'Markdown' : 'Code';
        return `# --- Cell ${idx + 1} (${kind}) ---\n${src.trimEnd()}`;
      })
      .join('\n\n');
  } catch {
    return rawText;
  }
}

export const ARGA_RUNTIME_PRELUDE = `
const createGrid = (rows, cols, fill = 0) =>
  Array.from({ length: rows }, () => Array(cols).fill(fill));

const cloneGrid = (g) => g.map((r) => [...r]);

const boundingBox = (cells) => {
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  for (const [r, c] of cells) {
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }
  return { minR, minC, maxR, maxC, height: maxR - minR + 1, width: maxC - minC + 1 };
};

const extractObjects = (g, connectivity = 4, ignoreColor = 0) => {
  const rows = g.length;
  const cols = g[0] ? g[0].length : 0;
  const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
  const dirs = connectivity === 8
    ? [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[-1,1],[1,-1],[1,1]]
    : [[-1,0],[1,0],[0,-1],[0,1]];
  const objects = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const color = g[r][c];
      if (visited[r][c] || color === ignoreColor) continue;
      const queue = [[r, c]];
      visited[r][c] = true;
      const cells = [];
      let touchesBorder = false;
      while (queue.length > 0) {
        const [cr, cc] = queue.shift();
        cells.push([cr, cc]);
        if (cr === 0 || cr === rows - 1 || cc === 0 || cc === cols - 1) touchesBorder = true;
        for (const [dr, dc] of dirs) {
          const nr = cr + dr, nc = cc + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !visited[nr][nc] && g[nr][nc] === color) {
            visited[nr][nc] = true;
            queue.push([nr, nc]);
          }
        }
      }
      const bbox = boundingBox(cells);
      objects.push({
        id: 'obj_' + objects.length,
        color,
        size: cells.length,
        bbox,
        cells,
        touchesBorder,
        isRectangular: cells.length === bbox.width * bbox.height
      });
    }
  }
  return objects;
};

const stampCells = (g, cells, color, dr = 0, dc = 0) => {
  const out = cloneGrid(g);
  const rows = out.length, cols = out[0] ? out[0].length : 0;
  for (const [r, c] of cells) {
    const nr = r + dr, nc = c + dc;
    if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out[nr][nc] = color;
  }
  return out;
};

const cropGrid = (g, minR, minC, maxR, maxC) => {
  const out = [];
  for (let r = minR; r <= maxR; r++) out.push(g[r].slice(minC, maxC + 1));
  return out;
};

const recolorGrid = (g, fromColor, toColor) =>
  g.map((row) => row.map((v) => (v === fromColor ? toColor : v)));

const rotate90 = (g) => {
  const rows = g.length, cols = g[0].length;
  const out = createGrid(cols, rows, 0);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[c][rows - 1 - r] = g[r][c];
  return out;
};

const flipH = (g) => g.map((row) => [...row].reverse());
const flipV = (g) => [...g].reverse().map((row) => [...row]);
`;
