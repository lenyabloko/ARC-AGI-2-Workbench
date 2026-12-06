import fs from 'node:fs/promises';
import clingo from 'clingo-wasm';
import { encodeGridAndArgaToAsp, parseClingoOutputGrid } from '../arc/clingoFacts';
import { compareGrids } from '../arc/engine';
import { ArcGrid, ArcTask, VerificationPairResult, VerificationReport } from '../arc/types';
import { REPO_WORKSPACE_DIR, resolveSafeRepoPath } from './repoArchive';

export interface ClingoVerifyResponse {
  report: VerificationReport;
  sampleFacts: string;
  solverVersion: string;
  solveTimeMs: number;
  includedRepoLpPaths: string[];
}

async function runSingleGridWithClingo(
  grid: ArcGrid,
  programCode: string,
  connectivity: 4 | 8
): Promise<{
  predicted: ArcGrid | null;
  solverVersion: string;
  durationMs: number;
  error?: string;
}> {
  const facts = encodeGridAndArgaToAsp(grid, connectivity);
  const fullProgram = `${facts}\n\n${programCode}\n\n#show out/3.\n#show out_size/2.\n`;
  const started = Date.now();
  const result = await clingo.run(fullProgram, 1);
  const durationMs = Date.now() - started;

  if (result.Result === 'ERROR') {
    return {
      predicted: null,
      solverVersion: 'clingo-wasm',
      durationMs,
      error: result.Error || 'Clingo syntax or grounding error.',
    };
  }

  if (result.Result === 'UNSATISFIABLE') {
    return {
      predicted: null,
      solverVersion: result.Solver || 'clingo-wasm',
      durationMs,
      error: 'UNSATISFIABLE: no answer set satisfied the ASP constraints.',
    };
  }

  const witness = result.Call?.[0]?.Witnesses?.[0];
  if (!witness) {
    return {
      predicted: null,
      solverVersion: result.Solver || 'clingo-wasm',
      durationMs,
      error: `Clingo returned ${result.Result} with 0 answer-set witnesses.`,
    };
  }

  const predicted = parseClingoOutputGrid(
    witness.Value,
    grid.length,
    grid[0]?.length ?? 0
  );

  return {
    predicted,
    solverVersion: result.Solver || 'clingo-wasm',
    durationMs,
  };
}

export async function verifyClingoProgramOnTask(options: {
  lpCode: string;
  task: ArcTask;
  connectivity?: 4 | 8;
  includeRepoLpPaths?: string[];
}): Promise<ClingoVerifyResponse> {
  const connectivity = options.connectivity === 8 ? 8 : 4;
  const includedRepoLpPaths: string[] = [];
  const repoLpChunks: string[] = [];

  for (const relPath of options.includeRepoLpPaths ?? []) {
    try {
      const safePath = resolveSafeRepoPath(REPO_WORKSPACE_DIR, relPath);
      const text = await fs.readFile(safePath, 'utf8');
      repoLpChunks.push(`% --- Included repo .lp: ${relPath} ---\n${text}`);
      includedRepoLpPaths.push(relPath);
    } catch {
      // Skip missing or non-workspace paths safely
    }
  }

  const combinedProgram =
    repoLpChunks.length > 0
      ? `${repoLpChunks.join('\n\n')}\n\n${options.lpCode}`
      : options.lpCode;

  const pairs: VerificationPairResult[] = [];
  let solverVersion = 'clingo-wasm';
  let solveTimeMs = 0;
  let codeError: string | undefined;

  for (let i = 0; i < options.task.train.length; i++) {
    const pair = options.task.train[i];
    const res = await runSingleGridWithClingo(pair.input, combinedProgram, connectivity);
    solverVersion = res.solverVersion;
    solveTimeMs += res.durationMs;

    if (res.error || !res.predicted) {
      codeError = codeError ?? res.error;
      pairs.push({
        index: i,
        passed: false,
        dimensionMatch: false,
        exactMatch: false,
        cellAccuracy: 0,
        totalCells: (pair.output?.length ?? 0) * (pair.output?.[0]?.length ?? 0),
        matchingCells: 0,
        diffCoords: [],
        predicted: null,
        error: res.error,
      });
      continue;
    }

    const expected = pair.output!;
    const cmp = compareGrids(res.predicted, expected);
    pairs.push({
      index: i,
      passed: cmp.exactMatch,
      dimensionMatch: cmp.dimensionMatch,
      exactMatch: cmp.exactMatch,
      cellAccuracy: cmp.cellAccuracy,
      totalCells: cmp.totalCells,
      matchingCells: cmp.matchingCells,
      diffCoords: cmp.diffCoords,
      predicted: res.predicted,
    });
  }

  const testPredictions: (ArcGrid | null)[] = [];
  for (const testPair of options.task.test) {
    const res = await runSingleGridWithClingo(testPair.input, combinedProgram, connectivity);
    solveTimeMs += res.durationMs;
    testPredictions.push(res.predicted);
  }

  const passedCount = pairs.filter((p) => p.passed).length;
  const totalCount = pairs.length;
  const meanAccuracy =
    totalCount > 0
      ? Math.round((pairs.reduce((sum, p) => sum + p.cellAccuracy, 0) / totalCount) * 10) / 10
      : 0;

  const sampleFacts = options.task.train[0]
    ? encodeGridAndArgaToAsp(options.task.train[0].input, connectivity)
    : '';

  return {
    report: {
      passedCount,
      totalCount,
      allPassed: totalCount > 0 && passedCount === totalCount,
      meanAccuracy,
      pairs,
      testPredictions,
      codeError,
    },
    sampleFacts,
    solverVersion,
    solveTimeMs,
    includedRepoLpPaths,
  };
}
