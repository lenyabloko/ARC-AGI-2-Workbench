import { ARGA_RUNTIME_PRELUDE } from './arga';
import {
  ArcGrid,
  ArcPair,
  ArcTask,
  DiffCoord,
  SubmissionPayload,
  TaskAttemptState,
  TaskSource,
  TaskStatus,
  VerificationPairResult,
  VerificationReport,
} from './types';

export const MAX_GRID_DIM = 30;
export const MIN_GRID_DIM = 1;

export function cloneGrid(grid: ArcGrid): ArcGrid {
  return grid.map((row) => [...row]);
}

export function createEmptyGrid(rows: number, cols: number, fill = 0): ArcGrid {
  const safeRows = Math.max(MIN_GRID_DIM, Math.min(MAX_GRID_DIM, Math.floor(rows)));
  const safeCols = Math.max(MIN_GRID_DIM, Math.min(MAX_GRID_DIM, Math.floor(cols)));
  const safeFill = Number.isInteger(fill) && fill >= 0 && fill <= 9 ? fill : 0;
  return Array.from({ length: safeRows }, () => Array(safeCols).fill(safeFill));
}

export function resizeGrid(grid: ArcGrid, newRows: number, newCols: number, fill = 0): ArcGrid {
  const rows = Math.max(MIN_GRID_DIM, Math.min(MAX_GRID_DIM, Math.floor(newRows)));
  const cols = Math.max(MIN_GRID_DIM, Math.min(MAX_GRID_DIM, Math.floor(newCols)));
  const result = createEmptyGrid(rows, cols, fill);
  for (let r = 0; r < Math.min(rows, grid.length); r++) {
    for (let c = 0; c < Math.min(cols, grid[r]?.length ?? 0); c++) {
      result[r][c] = grid[r][c];
    }
  }
  return result;
}

export function rotateGrid90(grid: ArcGrid): ArcGrid {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  if (rows === 0 || cols === 0) return cloneGrid(grid);
  const next = createEmptyGrid(cols, rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      next[c][rows - 1 - r] = grid[r][c];
    }
  }
  return next;
}

export function flipGridHorizontal(grid: ArcGrid): ArcGrid {
  return grid.map((row) => [...row].reverse());
}

export function flipGridVertical(grid: ArcGrid): ArcGrid {
  return [...grid].reverse().map((row) => [...row]);
}

export function floodFillGrid(grid: ArcGrid, startR: number, startC: number, newColor: number): ArcGrid {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  if (startR < 0 || startR >= rows || startC < 0 || startC >= cols) return cloneGrid(grid);
  const targetColor = grid[startR][startC];
  if (targetColor === newColor) return cloneGrid(grid);

  const next = cloneGrid(grid);
  const queue: Array<[number, number]> = [[startR, startC]];
  const visited = new Set<string>([`${startR},${startC}`]);

  while (queue.length > 0) {
    const [r, c] = queue.shift()!;
    next[r][c] = newColor;
    const neighbors: Array<[number, number]> = [
      [r - 1, c],
      [r + 1, c],
      [r, c - 1],
      [r, c + 1],
    ];
    for (const [nr, nc] of neighbors) {
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
        const key = `${nr},${nc}`;
        if (!visited.has(key) && next[nr][nc] === targetColor) {
          visited.add(key);
          queue.push([nr, nc]);
        }
      }
    }
  }
  return next;
}

export function validateArcGrid(grid: unknown): grid is ArcGrid {
  if (!Array.isArray(grid) || grid.length < MIN_GRID_DIM || grid.length > MAX_GRID_DIM) {
    return false;
  }
  const width = Array.isArray(grid[0]) ? grid[0].length : -1;
  if (width < MIN_GRID_DIM || width > MAX_GRID_DIM) {
    return false;
  }
  for (const row of grid) {
    if (!Array.isArray(row) || row.length !== width) {
      return false;
    }
    for (const cell of row) {
      if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell > 9) {
        return false;
      }
    }
  }
  return true;
}

function validatePairList(pairs: unknown, requireOutput: boolean): pairs is ArcPair[] {
  if (!Array.isArray(pairs) || pairs.length === 0) return false;
  for (const pair of pairs) {
    if (!pair || typeof pair !== 'object') return false;
    const p = pair as Record<string, unknown>;
    if (!validateArcGrid(p.input)) return false;
    if (requireOutput && !validateArcGrid(p.output)) return false;
    if (p.output !== undefined && !validateArcGrid(p.output)) return false;
  }
  return true;
}

function extractGridCandidate(val: unknown): ArcGrid | null {
  if (validateArcGrid(val)) return cloneGrid(val);
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const g = (val as Record<string, unknown>).grid;
    if (validateArcGrid(g)) return cloneGrid(g);
  }
  return null;
}

function tryParseR7TaskGrids(
  obj: Record<string, unknown>,
  defaultId: string,
  source: TaskSource,
  meta?: { driveFileId?: string; driveFileName?: string }
): ArcTask | null {
  const trainMap = new Map<number, { input?: ArcGrid; output?: ArcGrid }>();
  const testMap = new Map<number, { input?: ArcGrid; output?: ArcGrid }>();

  for (const [key, val] of Object.entries(obj)) {
    const dMatch = key.match(/^d(\d+)_(in|out)$/);
    if (dMatch) {
      const idx = Number(dMatch[1]);
      const grid = extractGridCandidate(val);
      if (!grid) continue;
      const cur = trainMap.get(idx) ?? {};
      if (dMatch[2] === 'in') cur.input = grid;
      else cur.output = grid;
      trainMap.set(idx, cur);
      continue;
    }

    const tMatch = key.match(/^t(\d+)_(in|out)$/);
    if (tMatch) {
      const idx = Number(tMatch[1]);
      const grid = extractGridCandidate(val);
      if (!grid) continue;
      const cur = testMap.get(idx) ?? {};
      if (tMatch[2] === 'in') cur.input = grid;
      else cur.output = grid;
      testMap.set(idx, cur);
    }
  }

  const train: ArcPair[] = Array.from(trainMap.entries())
    .sort((a, b) => a[0] - b[0])
    .filter(([, p]) => Boolean(p.input && p.output))
    .map(([, p]) => ({ input: p.input!, output: p.output! }));

  const test: ArcPair[] = Array.from(testMap.entries())
    .sort((a, b) => a[0] - b[0])
    .filter(([, p]) => Boolean(p.input))
    .map(([, p]) => ({ input: p.input!, output: p.output }));

  if (train.length === 0 || test.length === 0) return null;

  const cleanId = defaultId.replace(/\.json$/i, '') || 'imported_task';
  return {
    id: cleanId,
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : cleanId,
    category: typeof obj.category === 'string' ? obj.category : 'r7 Task Grid',
    source,
    driveFileId: meta?.driveFileId,
    driveFileName: meta?.driveFileName,
    train,
    test,
  };
}

export function parseArcTaskJson(
  rawText: string,
  defaultId = 'imported_task',
  source: TaskSource = 'local',
  meta?: { driveFileId?: string; driveFileName?: string }
): ArcTask[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Invalid JSON syntax. Please provide valid ARC-AGI-2 task JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ARC task JSON must be a JSON object containing train and test arrays or a task dictionary.');
  }

  const obj = parsed as Record<string, unknown>;

  // Native r7 task grid format: { d0_in: {grid}, d0_out: {grid}, ..., t0_in: {grid} }
  if ('d0_in' in obj && 't0_in' in obj) {
    const r7Task = tryParseR7TaskGrids(obj, defaultId, source, meta);
    if (r7Task) return [r7Task];
  }

  // Single task format: { train: [...], test: [...] }
  if ('train' in obj && 'test' in obj) {
    if (!validatePairList(obj.train, true)) {
      throw new Error('Invalid "train" pairs: every training pair must contain valid 1x1..30x30 grids of integers 0-9.');
    }
    if (!validatePairList(obj.test, false)) {
      throw new Error('Invalid "test" pairs: every test entry must contain a valid input grid of integers 0-9.');
    }
    const cleanId = defaultId.replace(/\.json$/i, '') || 'imported_task';
    return [
      {
        id: cleanId,
        title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : cleanId,
        category: typeof obj.category === 'string' ? obj.category : 'Imported Task',
        source,
        driveFileId: meta?.driveFileId,
        driveFileName: meta?.driveFileName,
        train: obj.train.map((p) => ({ input: cloneGrid(p.input), output: cloneGrid(p.output!) })),
        test: obj.test.map((p) => ({
          input: cloneGrid(p.input),
          output: p.output ? cloneGrid(p.output) : undefined,
        })),
      },
    ];
  }

  // Multi-task dictionary format (e.g. arc-agi_evaluation_challenges.json)
  const tasks: ArcTask[] = [];
  for (const [taskId, val] of Object.entries(obj)) {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const entry = val as Record<string, unknown>;
      if (validatePairList(entry.train, true) && validatePairList(entry.test, false)) {
        tasks.push({
          id: taskId,
          title: taskId,
          category: 'Repository Bundle',
          source,
          driveFileId: meta?.driveFileId,
          driveFileName: meta?.driveFileName,
          train: entry.train.map((p) => ({ input: cloneGrid(p.input), output: cloneGrid(p.output!) })),
          test: entry.test.map((p) => ({
            input: cloneGrid(p.input),
            output: p.output ? cloneGrid(p.output) : undefined,
          })),
        });
      }
    }
  }

  if (tasks.length === 0) {
    throw new Error('No valid ARC-AGI-2 tasks found. Expected { train: [...], test: [...] }, r7 { d0_in, ... }, or a task dictionary.');
  }

  return tasks;
}

export function compareGrids(predicted: ArcGrid | null, expected: ArcGrid): Omit<VerificationPairResult, 'index' | 'error'> {
  const expRows = expected.length;
  const expCols = expected[0]?.length ?? 0;
  const totalCells = expRows * expCols;

  if (!predicted || !validateArcGrid(predicted)) {
    return {
      passed: false,
      dimensionMatch: false,
      exactMatch: false,
      cellAccuracy: 0,
      totalCells,
      matchingCells: 0,
      diffCoords: [],
      predicted,
    };
  }

  const predRows = predicted.length;
  const predCols = predicted[0]?.length ?? 0;
  const dimensionMatch = predRows === expRows && predCols === expCols;

  const maxR = Math.max(predRows, expRows);
  const maxC = Math.max(predCols, expCols);
  let matchingCells = 0;
  const diffCoords: DiffCoord[] = [];

  for (let r = 0; r < maxR; r++) {
    for (let c = 0; c < maxC; c++) {
      const pVal = r < predRows && c < predCols ? predicted[r][c] : null;
      const eVal = r < expRows && c < expCols ? expected[r][c] : null;
      if (pVal !== null && eVal !== null && pVal === eVal) {
        matchingCells++;
      } else {
        diffCoords.push({ r, c, predicted: pVal, expected: eVal });
      }
    }
  }

  const denom = Math.max(totalCells, predRows * predCols, 1);
  const cellAccuracy = Math.round((matchingCells / denom) * 1000) / 10;
  const exactMatch = dimensionMatch && diffCoords.length === 0;

  return {
    passed: exactMatch,
    dimensionMatch,
    exactMatch,
    cellAccuracy,
    totalCells,
    matchingCells,
    diffCoords,
    predicted: cloneGrid(predicted),
  };
}

export function extractTransformCode(rawCode: string): string {
  const fencedMatch = rawCode.match(/```(?:javascript|js|typescript|ts)?\s*([\s\S]*?)```/i);
  const cleaned = fencedMatch ? fencedMatch[1].trim() : rawCode.trim();
  return cleaned;
}

export function executeTransformCode(
  rawCode: string,
  inputGrid: ArcGrid
): { output: ArcGrid | null; error?: string } {
  const code = extractTransformCode(rawCode);
  if (!code) {
    return { output: null, error: 'Transform code is empty.' };
  }

  // Block dangerous globals inside synthesized snippet
  const blockedPatterns = /\b(fetch|XMLHttpRequest|WebSocket|process|require|import|eval|Function|globalThis|window|document|localStorage|sessionStorage)\b/;
  if (blockedPatterns.test(code)) {
    return { output: null, error: 'Synthesized transform references disallowed runtime identifiers.' };
  }

  try {
    const runner = new Function(
      'grid',
      `"use strict";
      const clone = (g) => g.map(r => [...r]);
      ${ARGA_RUNTIME_PRELUDE}
      ${code}
      if (typeof transform !== 'function') {
        throw new Error('Code must define function transform(grid)');
      }
      return transform(clone(grid));`
    );

    const result = runner(cloneGrid(inputGrid));
    if (!validateArcGrid(result)) {
      return {
        output: null,
        error: 'transform(grid) returned an invalid grid (must be a rectangular 2D array 1x1..30x30 of integers 0-9).',
      };
    }
    return { output: cloneGrid(result) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { output: null, error: message };
  }
}

export function verifyProgramOnTask(rawCode: string, task: ArcTask): VerificationReport {
  const pairs: VerificationPairResult[] = [];
  let passedCount = 0;
  let accuracySum = 0;

  for (let i = 0; i < task.train.length; i++) {
    const pair = task.train[i];
    const expected = pair.output!;
    const exec = executeTransformCode(rawCode, pair.input);
    if (exec.error || !exec.output) {
      const comparison = compareGrids(null, expected);
      pairs.push({
        ...comparison,
        index: i,
        error: exec.error ?? 'Execution failed',
      });
    } else {
      const comparison = compareGrids(exec.output, expected);
      if (comparison.passed) passedCount++;
      accuracySum += comparison.cellAccuracy;
      pairs.push({
        ...comparison,
        index: i,
      });
    }
  }

  const testPredictions = task.test.map((testPair) => {
    const exec = executeTransformCode(rawCode, testPair.input);
    return exec.output;
  });

  const totalCount = task.train.length;
  return {
    passedCount,
    totalCount,
    allPassed: totalCount > 0 && passedCount === totalCount,
    meanAccuracy: totalCount > 0 ? Math.round((accuracySum / totalCount) * 10) / 10 : 0,
    pairs,
    testPredictions,
  };
}

export function computeTaskStatus(task: ArcTask, attemptState?: TaskAttemptState): TaskStatus {
  if (!attemptState) return 'unsolved';

  // If ground-truth test output exists, check pass@2 exact match
  const hasGroundTruth = task.test.every((t) => t.output && validateArcGrid(t.output));
  if (hasGroundTruth && attemptState.testAttempts.length === task.test.length) {
    const allTestExact = task.test.every((t, idx) => {
      const pair = attemptState.testAttempts[idx];
      if (!pair || !t.output) return false;
      const m1 = compareGrids(pair.attempt_1, t.output).exactMatch;
      const m2 = compareGrids(pair.attempt_2, t.output).exactMatch;
      return m1 || m2;
    });
    if (allTestExact) return 'exact_match';
  }

  if (attemptState.lastVerification?.allPassed) {
    return 'train_verified';
  }

  const hasEditedAttempt = attemptState.testAttempts.some(
    (p, idx) =>
      JSON.stringify(p.attempt_1) !== JSON.stringify(task.test[idx]?.input) ||
      JSON.stringify(p.attempt_2) !== JSON.stringify(task.test[idx]?.input)
  );
  if (hasEditedAttempt || Boolean(attemptState.activeCode)) {
    return 'draft';
  }

  return 'unsolved';
}

export function analyzeGridStats(grid: ArcGrid): {
  rows: number;
  cols: number;
  nonZeroCount: number;
  colorCounts: Array<{ color: number; count: number }>;
} {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const counts = new Map<number, number>();
  let nonZeroCount = 0;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v = grid[r][c];
      if (v !== 0) nonZeroCount++;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
  }

  const colorCounts = Array.from(counts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([color, count]) => ({ color, count }));

  return { rows, cols, nonZeroCount, colorCounts };
}

export function buildSubmissionPayload(
  tasks: ArcTask[],
  attemptsByTaskId: Record<string, TaskAttemptState>
): SubmissionPayload {
  const payload: SubmissionPayload = {};
  for (const task of tasks) {
    const state = attemptsByTaskId[task.id];
    payload[task.id] = task.test.map((testPair, idx) => {
      const existing = state?.testAttempts[idx];
      return {
        attempt_1: existing?.attempt_1 ? cloneGrid(existing.attempt_1) : cloneGrid(testPair.input),
        attempt_2: existing?.attempt_2 ? cloneGrid(existing.attempt_2) : cloneGrid(testPair.input),
      };
    });
  }
  return payload;
}

export function createInitialAttemptState(task: ArcTask): TaskAttemptState {
  return {
    taskId: task.id,
    testAttempts: task.test.map((t) => ({
      attempt_1: cloneGrid(t.input),
      attempt_2: cloneGrid(t.input),
    })),
    updatedAt: Date.now(),
  };
}
