import { ArcTask } from './types';

export interface CuratedArcTask extends ArcTask {
  referenceCode: string;
  referenceHypothesis: string;
}

export const SAMPLE_ARC_TASKS: CuratedArcTask[] = [
  {
    id: 'gravity_stack_01',
    title: 'Color Gravity Compaction',
    category: 'Physics & Gravity',
    source: 'builtin',
    referenceHypothesis:
      'Each column behaves independently: collect all non-zero cells top-to-bottom and pack them toward the bottom row while preserving vertical order.',
    referenceCode: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = Array.from({ length: rows }, () => Array(cols).fill(0));
  for (let c = 0; c < cols; c++) {
    const vals = [];
    for (let r = 0; r < rows; r++) {
      if (grid[r][c] !== 0) vals.push(grid[r][c]);
    }
    let writeR = rows - 1;
    for (let i = vals.length - 1; i >= 0; i--) {
      out[writeR][c] = vals[i];
      writeR--;
    }
  }
  return out;
}`,
    train: [
      {
        input: [
          [0, 2, 0, 0, 1],
          [3, 0, 4, 0, 0],
          [0, 5, 0, 0, 2],
          [1, 0, 0, 6, 0],
          [0, 0, 0, 0, 0],
        ],
        output: [
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
          [3, 2, 0, 0, 1],
          [1, 5, 4, 6, 2],
        ],
      },
      {
        input: [
          [4, 0, 7, 0],
          [0, 8, 0, 0],
          [2, 0, 0, 3],
          [0, 0, 7, 0],
        ],
        output: [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [4, 0, 7, 0],
          [2, 8, 7, 3],
        ],
      },
      {
        input: [
          [0, 9, 0],
          [0, 0, 6],
          [1, 3, 0],
          [0, 0, 0],
        ],
        output: [
          [0, 0, 0],
          [0, 0, 0],
          [0, 9, 0],
          [1, 3, 6],
        ],
      },
    ],
    test: [
      {
        input: [
          [2, 0, 5, 0, 0],
          [0, 1, 0, 8, 0],
          [4, 0, 3, 0, 7],
          [0, 6, 0, 0, 0],
          [0, 0, 0, 2, 9],
        ],
        output: [
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0],
          [2, 1, 5, 8, 7],
          [4, 6, 3, 2, 9],
        ],
      },
    ],
  },
  {
    id: 'symmetry_mirror_02',
    title: 'Four-Way Quadrant Reflection',
    category: 'Symmetry & Tiling',
    source: 'builtin',
    referenceHypothesis:
      'Construct a 2x2 output of size (2*H) x (2*W): top-left is input, top-right is horizontally flipped, bottom-left is vertically flipped, and bottom-right is flipped both ways.',
    referenceCode: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = Array.from({ length: rows * 2 }, () => Array(cols * 2).fill(0));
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
    train: [
      {
        input: [
          [1, 0, 0],
          [0, 2, 0],
          [0, 0, 3],
        ],
        output: [
          [1, 0, 0, 0, 0, 1],
          [0, 2, 0, 0, 2, 0],
          [0, 0, 3, 3, 0, 0],
          [0, 0, 3, 3, 0, 0],
          [0, 2, 0, 0, 2, 0],
          [1, 0, 0, 0, 0, 1],
        ],
      },
      {
        input: [
          [4, 4, 0],
          [0, 5, 1],
        ],
        output: [
          [4, 4, 0, 0, 4, 4],
          [0, 5, 1, 1, 5, 0],
          [0, 5, 1, 1, 5, 0],
          [4, 4, 0, 0, 4, 4],
        ],
      },
      {
        input: [
          [0, 8],
          [2, 8],
          [2, 0],
        ],
        output: [
          [0, 8, 8, 0],
          [2, 8, 8, 2],
          [2, 0, 0, 2],
          [2, 0, 0, 2],
          [2, 8, 8, 2],
          [0, 8, 8, 0],
        ],
      },
    ],
    test: [
      {
        input: [
          [6, 0, 1],
          [6, 4, 0],
          [0, 4, 2],
        ],
        output: [
          [6, 0, 1, 1, 0, 6],
          [6, 4, 0, 0, 4, 6],
          [0, 4, 2, 2, 4, 0],
          [0, 4, 2, 2, 4, 0],
          [6, 4, 0, 0, 4, 6],
          [6, 0, 1, 1, 0, 6],
        ],
      },
    ],
  },
  {
    id: 'hollow_fill_03',
    title: 'Enclosed Cavity Flood Fill',
    category: 'Topology & Enclosure',
    source: 'builtin',
    referenceHypothesis:
      'Find all zero-valued cells unreachable from the grid boundary via 4-connected orthogonal moves through zero cells, and fill those enclosed cavities with cyan (8).',
    referenceCode: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = grid.map(r => [...r]);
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
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const [dr, dc] of dirs) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !reachable[nr][nc] && grid[nr][nc] === 0) {
        reachable[nr][nc] = true;
        queue.push([nr, nc]);
      }
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (out[r][c] === 0 && !reachable[r][c]) {
        out[r][c] = 8;
      }
    }
  }
  return out;
}`,
    train: [
      {
        input: [
          [0, 0, 0, 0, 0, 0],
          [0, 2, 2, 2, 2, 0],
          [0, 2, 0, 0, 2, 0],
          [0, 2, 0, 0, 2, 0],
          [0, 2, 2, 2, 2, 0],
          [0, 0, 0, 0, 0, 0],
        ],
        output: [
          [0, 0, 0, 0, 0, 0],
          [0, 2, 2, 2, 2, 0],
          [0, 2, 8, 8, 2, 0],
          [0, 2, 8, 8, 2, 0],
          [0, 2, 2, 2, 2, 0],
          [0, 0, 0, 0, 0, 0],
        ],
      },
      {
        input: [
          [3, 3, 3, 0, 0, 0, 0],
          [3, 0, 3, 0, 1, 1, 1],
          [3, 3, 3, 0, 1, 0, 1],
          [0, 0, 0, 0, 1, 1, 1],
        ],
        output: [
          [3, 3, 3, 0, 0, 0, 0],
          [3, 8, 3, 0, 1, 1, 1],
          [3, 3, 3, 0, 1, 8, 1],
          [0, 0, 0, 0, 1, 1, 1],
        ],
      },
      {
        input: [
          [0, 4, 4, 4, 4, 0],
          [0, 4, 0, 0, 0, 0],
          [0, 4, 4, 4, 4, 0],
        ],
        output: [
          [0, 4, 4, 4, 4, 0],
          [0, 4, 0, 0, 0, 0],
          [0, 4, 4, 4, 4, 0],
        ],
      },
    ],
    test: [
      {
        input: [
          [0, 0, 0, 0, 0, 0, 0],
          [0, 5, 5, 5, 5, 5, 0],
          [0, 5, 0, 0, 0, 5, 0],
          [0, 5, 0, 5, 0, 5, 0],
          [0, 5, 0, 0, 0, 5, 0],
          [0, 5, 5, 5, 5, 5, 0],
          [0, 0, 0, 0, 0, 0, 0],
        ],
        output: [
          [0, 0, 0, 0, 0, 0, 0],
          [0, 5, 5, 5, 5, 5, 0],
          [0, 5, 8, 8, 8, 5, 0],
          [0, 5, 8, 5, 8, 5, 0],
          [0, 5, 8, 8, 8, 5, 0],
          [0, 5, 5, 5, 5, 5, 0],
          [0, 0, 0, 0, 0, 0, 0],
        ],
      },
    ],
  },
  {
    id: 'tile_scale_04',
    title: 'Self-Similar Kronecker Tiling',
    category: 'Fractal & Scaling',
    source: 'builtin',
    referenceHypothesis:
      'Expand an HxW grid to (H*H)x(W*W). Each non-zero cell at (r, c) stamps a full copy of the original grid into block (r, c), while zero cells leave an HxW block of zeros.',
    referenceCode: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = Array.from({ length: rows * rows }, () => Array(cols * cols).fill(0));
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      if (grid[br][bc] !== 0) {
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            out[br * rows + r][bc * cols + c] = grid[r][c];
          }
        }
      }
    }
  }
  return out;
}`,
    train: [
      {
        input: [
          [1, 0],
          [1, 1],
        ],
        output: [
          [1, 0, 0, 0],
          [1, 1, 0, 0],
          [1, 0, 1, 0],
          [1, 1, 1, 1],
        ],
      },
      {
        input: [
          [0, 2, 0],
          [2, 2, 2],
          [0, 2, 0],
        ],
        output: [
          [0, 0, 0, 0, 2, 0, 0, 0, 0],
          [0, 0, 0, 2, 2, 2, 0, 0, 0],
          [0, 0, 0, 0, 2, 0, 0, 0, 0],
          [0, 2, 0, 0, 2, 0, 0, 2, 0],
          [2, 2, 2, 2, 2, 2, 2, 2, 2],
          [0, 2, 0, 0, 2, 0, 0, 2, 0],
          [0, 0, 0, 0, 2, 0, 0, 0, 0],
          [0, 0, 0, 2, 2, 2, 0, 0, 0],
          [0, 0, 0, 0, 2, 0, 0, 0, 0],
        ],
      },
    ],
    test: [
      {
        input: [
          [4, 0, 4],
          [0, 4, 0],
          [4, 0, 4],
        ],
        output: [
          [4, 0, 4, 0, 0, 0, 4, 0, 4],
          [0, 4, 0, 0, 0, 0, 0, 4, 0],
          [4, 0, 4, 0, 0, 0, 4, 0, 4],
          [0, 0, 0, 4, 0, 4, 0, 0, 0],
          [0, 0, 0, 0, 4, 0, 0, 0, 0],
          [0, 0, 0, 4, 0, 4, 0, 0, 0],
          [4, 0, 4, 0, 0, 0, 4, 0, 4],
          [0, 4, 0, 0, 0, 0, 0, 4, 0],
          [4, 0, 4, 0, 0, 0, 4, 0, 4],
        ],
      },
    ],
  },
  {
    id: 'ray_connect_05',
    title: 'Matching Marker Line Bridge',
    category: 'Spatial Alignment',
    source: 'builtin',
    referenceHypothesis:
      'For every pair of same-colored non-zero cells aligned in the same row or same column with only zeros between them, fill the segment connecting them with that color.',
    referenceCode: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  const out = grid.map(r => [...r]);
  for (let r = 0; r < rows; r++) {
    for (let c1 = 0; c1 < cols; c1++) {
      const color = grid[r][c1];
      if (color === 0) continue;
      for (let c2 = c1 + 1; c2 < cols; c2++) {
        if (grid[r][c2] === color) {
          for (let c = c1 + 1; c < c2; c++) out[r][c] = color;
          break;
        } else if (grid[r][c2] !== 0) {
          break;
        }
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
        } else if (grid[r2][c] !== 0) {
          break;
        }
      }
    }
  }
  return out;
}`,
    train: [
      {
        input: [
          [0, 2, 0, 0, 2, 0],
          [0, 0, 0, 0, 0, 0],
          [3, 0, 0, 0, 0, 0],
          [0, 0, 1, 0, 0, 1],
          [3, 0, 0, 0, 0, 0],
        ],
        output: [
          [0, 2, 2, 2, 2, 0],
          [0, 0, 0, 0, 0, 0],
          [3, 0, 0, 0, 0, 0],
          [3, 0, 1, 1, 1, 1],
          [3, 0, 0, 0, 0, 0],
        ],
      },
      {
        input: [
          [0, 0, 4, 0, 0],
          [6, 0, 0, 0, 6],
          [0, 0, 0, 0, 0],
          [0, 0, 4, 0, 0],
        ],
        output: [
          [0, 0, 4, 0, 0],
          [6, 6, 4, 6, 6],
          [0, 0, 4, 0, 0],
          [0, 0, 4, 0, 0],
        ],
      },
      {
        input: [
          [7, 0, 0, 7],
          [0, 0, 0, 0],
          [0, 5, 0, 0],
          [0, 5, 0, 0],
        ],
        output: [
          [7, 7, 7, 7],
          [0, 0, 0, 0],
          [0, 5, 0, 0],
          [0, 5, 0, 0],
        ],
      },
    ],
    test: [
      {
        input: [
          [0, 1, 0, 0, 0, 1],
          [0, 0, 0, 2, 0, 0],
          [4, 0, 0, 0, 0, 0],
          [0, 0, 0, 2, 0, 0],
          [4, 0, 0, 0, 0, 0],
        ],
        output: [
          [0, 1, 1, 1, 1, 1],
          [0, 0, 0, 2, 0, 0],
          [4, 0, 0, 2, 0, 0],
          [4, 0, 0, 2, 0, 0],
          [4, 0, 0, 0, 0, 0],
        ],
      },
    ],
  },
  {
    id: 'border_extract_06',
    title: 'Active Bounding Box Extraction',
    category: 'Object Cropping',
    source: 'builtin',
    referenceHypothesis:
      'Compute the tight bounding rectangle enclosing all non-zero cells in the grid and crop the grid cleanly to that sub-rectangle.',
    referenceCode: `function transform(grid) {
  const rows = grid.length;
  const cols = grid[0].length;
  let minR = rows, maxR = -1, minC = cols, maxC = -1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (grid[r][c] !== 0) {
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
  }
  if (maxR === -1) return [[0]];
  const out = [];
  for (let r = minR; r <= maxR; r++) {
    out.push(grid[r].slice(minC, maxC + 1));
  }
  return out;
}`,
    train: [
      {
        input: [
          [0, 0, 0, 0, 0, 0],
          [0, 0, 3, 3, 0, 0],
          [0, 0, 3, 0, 3, 0],
          [0, 0, 0, 0, 0, 0],
        ],
        output: [
          [3, 3, 0],
          [3, 0, 3],
        ],
      },
      {
        input: [
          [0, 0, 0, 0, 0],
          [0, 7, 0, 0, 0],
          [0, 7, 7, 0, 0],
          [0, 0, 7, 0, 0],
          [0, 0, 0, 0, 0],
        ],
        output: [
          [7, 0],
          [7, 7],
          [0, 7],
        ],
      },
    ],
    test: [
      {
        input: [
          [0, 0, 0, 0, 0, 0],
          [0, 0, 0, 0, 0, 0],
          [0, 9, 0, 9, 0, 0],
          [0, 9, 4, 9, 0, 0],
          [0, 0, 0, 0, 0, 0],
        ],
        output: [
          [9, 0, 9],
          [9, 4, 9],
        ],
      },
    ],
  },
];
