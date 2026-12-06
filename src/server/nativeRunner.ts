import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { compareGrids } from '../arc/engine';
import {
  ArcGrid,
  ArcTask,
  NativeDiffResult,
  NativeProgramVariantKind,
  NativeRunReport,
  NativeSceneGraph,
  VerificationPairResult,
} from '../arc/types';
import {
  ensureNativeWorkSymlink,
  REPO_WORKSPACE_DIR,
  resolveNativeRepoPaths,
} from './repoArchive';

const execFileAsync = promisify(execFile);
const BRIDGE_SCRIPT_PATH = path.resolve(process.cwd(), 'src/server/native_bridge.py');
const WORKSPACE_PYLIBS_DIR = path.resolve(process.cwd(), '.pylibs');
const TMP_PYLIBS_DIR = path.join(os.tmpdir(), 'r7_pylibs');
const REQUIRED_PYTHON_IMPORTS = ['clingo', 'networkx', 'numpy', 'matplotlib', 'PIL', 'scipy'] as const;
const REQUIRED_PIP_PACKAGES = ['clingo', 'networkx', 'numpy', 'matplotlib', 'pillow', 'scipy'] as const;

let pythonRuntimeReady = false;
let pythonBootstrapPromise: Promise<void> | null = null;
let verifiedPythonLibDirs: string[] | null = null;

export function getCandidatePythonLibDirs(): string[] {
  return [TMP_PYLIBS_DIR, WORKSPACE_PYLIBS_DIR];
}

export function mergePythonPath(existingPythonPath: string | undefined, extraDirs: string[]): string {
  const parts: string[] = [];
  for (const dir of extraDirs) {
    if (dir && !parts.includes(dir)) {
      parts.push(dir);
    }
  }
  if (existingPythonPath) {
    for (const seg of existingPythonPath.split(path.delimiter)) {
      if (seg && !parts.includes(seg)) {
        parts.push(seg);
      }
    }
  }
  return parts.join(path.delimiter);
}

export function getNativePythonEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const candidateDirs =
    verifiedPythonLibDirs !== null
      ? verifiedPythonLibDirs
      : getCandidatePythonLibDirs().filter((dir) => {
          try {
            return fsSync.statSync(dir).isDirectory();
          } catch {
            return false;
          }
        });
  const merged = mergePythonPath(baseEnv.PYTHONPATH, candidateDirs);
  return {
    ...baseEnv,
    PYTHONUNBUFFERED: '1',
    ...(merged ? { PYTHONPATH: merged } : {}),
  };
}

async function checkPythonImportsInDir(dir: string | null): Promise<boolean> {
  try {
    const checkExpr = `import ${REQUIRED_PYTHON_IMPORTS.join(', ')}`;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
    };
    if (dir) {
      env.PYTHONPATH = dir;
    } else {
      delete env.PYTHONPATH;
    }
    await execFileAsync('python3', ['-s', '-c', checkExpr], {
      env,
      timeout: 15_000,
    });
    return true;
  } catch {
    return false;
  }
}

async function resolveWorkingPythonLibDirs(): Promise<string[] | null> {
  if (await checkPythonImportsInDir(null)) {
    return [];
  }
  for (const dir of getCandidatePythonLibDirs()) {
    try {
      if (!fsSync.statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    if (await checkPythonImportsInDir(dir)) {
      return [dir];
    }
  }
  return null;
}

export async function ensureNativePythonRuntime(): Promise<void> {
  if (pythonRuntimeReady) return;
  if (pythonBootstrapPromise) return pythonBootstrapPromise;

  pythonBootstrapPromise = (async () => {
    const existingWorking = await resolveWorkingPythonLibDirs();
    if (existingWorking !== null) {
      verifiedPythonLibDirs = existingWorking;
      pythonRuntimeReady = true;
      return;
    }

    // Reinstall cleanly into TMP_PYLIBS_DIR so corrupted partial files never remain
    await fs.rm(TMP_PYLIBS_DIR, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(TMP_PYLIBS_DIR, { recursive: true });

    const bootstrapTarget = TMP_PYLIBS_DIR;
    const hasPip = await execFileAsync('python3', ['-m', 'pip', '--version'], { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);

    if (hasPip) {
      await execFileAsync(
        'python3',
        [
          '-m',
          'pip',
          'install',
          '--no-cache-dir',
          '--no-warn-script-location',
          '--target',
          bootstrapTarget,
          ...REQUIRED_PIP_PACKAGES,
        ],
        { timeout: 300_000 }
      );
    } else {
      const getPipPath = path.join(os.tmpdir(), `get-pip-${process.pid}.py`);
      try {
        const res = await fetch('https://bootstrap.pypa.io/get-pip.py');
        if (!res.ok) {
          throw new Error(`Failed to fetch get-pip.py (${res.status})`);
        }
        const scriptBuf = Buffer.from(await res.arrayBuffer());
        await fs.writeFile(getPipPath, scriptBuf);
        await execFileAsync(
          'python3',
          [
            getPipPath,
            '--no-cache-dir',
            '--no-warn-script-location',
            '--target',
            bootstrapTarget,
            ...REQUIRED_PIP_PACKAGES,
          ],
          { timeout: 300_000 }
        );
      } finally {
        await fs.unlink(getPipPath).catch(() => undefined);
      }
    }

    const okAfter = await checkPythonImportsInDir(bootstrapTarget);
    if (!okAfter) {
      throw new Error(
        `Python runtime is missing required r7 modules (${REQUIRED_PYTHON_IMPORTS.join(', ')}).`
      );
    }
    verifiedPythonLibDirs = [bootstrapTarget];
    pythonRuntimeReady = true;
  })().finally(() => {
    pythonBootstrapPromise = null;
  });

  return pythonBootstrapPromise;
}

export async function isNativeR7Available(
  repoRoot: string = REPO_WORKSPACE_DIR
): Promise<boolean> {
  const paths = await resolveNativeRepoPaths(repoRoot);
  return Boolean(paths?.hasFullRuntime);
}

interface BridgeRawResponse {
  ok?: boolean;
  hasNativeR7?: boolean;
  error?: string;
  traceback?: string;
  status?: string;
  variant?: NativeProgramVariantKind;
  abstraction?: string;
  barrierUsed?: boolean;
  trainPredictions?: Array<{
    index: number;
    predicted: ArcGrid | null;
    error?: string | null;
  }>;
  testPredictions?: (ArcGrid | null)[];
  tracePasses?: NativeRunReport['tracePasses'];
  sampleFacts?: string;
  diffByPair?: Record<string, NativeDiffResult>;
  reads?: string[];
  words?: string[];
  expandedCode?: string;
  codeError?: string | null;
  solverVersion?: string;
  solveTimeMs?: number;
  probeResult?: unknown;
  gridKey?: string;
  rows?: number;
  cols?: number;
  delta?: string;
  stored?: Record<string, unknown>;
  nodes?: NativeSceneGraph['nodes'];
  edges?: NativeSceneGraph['edges'];
  aspFacts?: string;
}

async function execNativeBridge(
  payload: Record<string, unknown>,
  repoRoot: string = REPO_WORKSPACE_DIR,
  timeoutMs = 35_000
): Promise<BridgeRawResponse> {
  await ensureNativePythonRuntime();
  const paths = await ensureNativeWorkSymlink(repoRoot);
  const fullPayload = {
    ...payload,
    repoRoot,
    workDir: paths?.workDir,
  };

  await fs.access(BRIDGE_SCRIPT_PATH);

  return new Promise<BridgeRawResponse>((resolve, reject) => {
    const proc = spawn('python3', ['-s', BRIDGE_SCRIPT_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: getNativePythonEnv(process.env),
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      reject(new Error(`Native r7 Python bridge timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    proc.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      const rawOut = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const rawErr = Buffer.concat(stderrChunks).toString('utf8').trim();

      if (!rawOut) {
        reject(
          new Error(
            rawErr || `Native r7 Python bridge exited (${code ?? 'unknown'}) with empty output.`
          )
        );
        return;
      }

      try {
        const parsed = JSON.parse(rawOut) as BridgeRawResponse;
        resolve(parsed);
      } catch {
        reject(
          new Error(
            `Failed to parse native r7 output (exit ${code ?? 'unknown'}): ${rawOut.slice(0, 400)}${
              rawErr ? `\nstderr: ${rawErr.slice(0, 300)}` : ''
            }`
          )
        );
      }
    });

    proc.stdin.write(JSON.stringify(fullPayload));
    proc.stdin.end();
  });
}

export async function runNativeClingoTask(options: {
  task: ArcTask;
  lpCode: string;
  lexiconCode?: string;
  variant?: NativeProgramVariantKind;
  abstraction?: string;
  repoRoot?: string;
}): Promise<NativeRunReport> {
  const repoRoot = options.repoRoot ?? REPO_WORKSPACE_DIR;
  const raw = await execNativeBridge(
    {
      command: 'run',
      task: options.task,
      lpCode: options.lpCode,
      lexiconCode: options.lexiconCode,
      variant: options.variant ?? 'fused',
      abstraction: options.abstraction ?? 'auto',
    },
    repoRoot,
    300_000
  );

  if (!raw.ok) {
    throw Object.assign(
      new Error(raw.error || 'Native r7 execution failed.'),
      { statusCode: raw.hasNativeR7 === false ? 400 : 500 }
    );
  }

  const pairs: VerificationPairResult[] = [];
  const rawPreds = raw.trainPredictions ?? [];

  for (let i = 0; i < options.task.train.length; i++) {
    const pair = options.task.train[i];
    const predEntry = rawPreds.find((p) => p.index === i);
    const predicted = predEntry?.predicted ?? null;
    const expected = pair.output!;
    if (!predicted) {
      const cmp = compareGrids(null, expected);
      pairs.push({
        ...cmp,
        index: i,
        error: predEntry?.error || raw.codeError || 'No rendered grid emitted.',
      });
    } else {
      const cmp = compareGrids(predicted, expected);
      pairs.push({
        ...cmp,
        index: i,
        passed: cmp.exactMatch,
      });
    }
  }

  const passedCount = pairs.filter((p) => p.passed).length;
  const totalCount = pairs.length;
  const meanAccuracy =
    totalCount > 0
      ? Math.round((pairs.reduce((s, p) => s + p.cellAccuracy, 0) / totalCount) * 10) / 10
      : 0;

  const diffByPair: Record<number, NativeDiffResult> = {};
  for (const [k, v] of Object.entries(raw.diffByPair ?? {})) {
    const numKey = Number(k);
    if (!Number.isNaN(numKey) && v) {
      diffByPair[numKey] = v;
    }
  }

  return {
    ok: true,
    status: raw.status || 'settled',
    variant: raw.variant ?? options.variant ?? 'fused',
    abstraction: raw.abstraction || options.abstraction || 'film',
    barrierUsed: Boolean(raw.barrierUsed),
    report: {
      passedCount,
      totalCount,
      allPassed: totalCount > 0 && passedCount === totalCount,
      meanAccuracy,
      pairs,
      testPredictions: raw.testPredictions ?? options.task.test.map(() => null),
      codeError: raw.codeError ?? undefined,
    },
    tracePasses: raw.tracePasses ?? [],
    sampleFacts: raw.sampleFacts ?? '',
    diffByPair,
    reads: raw.reads ?? [],
    words: raw.words ?? [],
    solverVersion: raw.solverVersion || 'clingo + r7 gol_brain',
    solveTimeMs: raw.solveTimeMs ?? 0,
  };
}

export async function inspectNativeSceneGraph(options: {
  task: ArcTask;
  gridKey: string;
  abstraction?: string;
  lpCode?: string;
  lexiconCode?: string;
  variant?: NativeProgramVariantKind;
  repoRoot?: string;
}): Promise<NativeSceneGraph> {
  const repoRoot = options.repoRoot ?? REPO_WORKSPACE_DIR;
  const raw = await execNativeBridge(
    {
      command: 'scene',
      task: options.task,
      gridKey: options.gridKey,
      abstraction: options.abstraction ?? 'auto',
      lpCode: options.lpCode ?? '',
      lexiconCode: options.lexiconCode,
      variant: options.variant ?? 'fused',
    },
    repoRoot,
    90_000
  );

  if (!raw.ok) {
    throw Object.assign(
      new Error(raw.error || 'Failed to inspect native ARCGraph_v2 scene.'),
      { statusCode: raw.hasNativeR7 === false ? 400 : 500 }
    );
  }

  return {
    gridKey: raw.gridKey ?? options.gridKey,
    rows: raw.rows ?? 0,
    cols: raw.cols ?? 0,
    abstraction: raw.abstraction ?? 'film',
    delta: raw.delta ?? '',
    stored: raw.stored ?? {},
    reads: raw.reads ?? [],
    nodes: raw.nodes ?? [],
    edges: raw.edges ?? [],
    aspFacts: raw.aspFacts ?? '',
  };
}

export async function inspectNativeSceneBundle(options: {
  task: ArcTask;
  gridKeys: string[];
  abstraction?: string;
  lpCode?: string;
  lexiconCode?: string;
  variant?: NativeProgramVariantKind;
  repoRoot?: string;
}): Promise<{
  abstraction: string;
  scenes: Record<
    string,
    {
      gridKey: string;
      rows: number;
      cols: number;
      abstraction: string;
      delta: string;
      aspFacts: string;
    }
  >;
}> {
  const repoRoot = options.repoRoot ?? REPO_WORKSPACE_DIR;
  const raw = (await execNativeBridge(
    {
      command: 'scene_bundle',
      task: options.task,
      gridKeys: options.gridKeys,
      abstraction: options.abstraction ?? 'auto',
      lpCode: options.lpCode ?? '',
      lexiconCode: options.lexiconCode,
      variant: options.variant ?? 'fused',
    },
    repoRoot,
    90_000
  )) as BridgeRawResponse & {
    scenes?: Record<
      string,
      {
        gridKey: string;
        rows: number;
        cols: number;
        abstraction: string;
        delta: string;
        aspFacts: string;
      }
    >;
  };

  if (!raw.ok) {
    throw Object.assign(
      new Error(raw.error || 'Failed to inspect native ARCGraph_v2 scene bundle.'),
      { statusCode: raw.hasNativeR7 === false ? 400 : 500 }
    );
  }

  return {
    abstraction: raw.abstraction ?? options.abstraction ?? 'film',
    scenes: raw.scenes ?? {},
  };
}

export async function probeNativeLexicon(options: {
  task: ArcTask;
  lpCode: string;
  lexiconCode?: string;
  abstraction?: string;
  repoRoot?: string;
}): Promise<{ ok: boolean; probeResult: unknown }> {
  const repoRoot = options.repoRoot ?? REPO_WORKSPACE_DIR;
  const raw = await execNativeBridge(
    {
      command: 'probe',
      task: options.task,
      lpCode: options.lpCode,
      lexiconCode: options.lexiconCode,
      abstraction: options.abstraction ?? 'auto',
    },
    repoRoot,
    120_000
  );

  if (!raw.ok) {
    throw Object.assign(
      new Error(raw.error || 'Native lexicon probe failed.'),
      { statusCode: raw.hasNativeR7 === false ? 400 : 500 }
    );
  }

  return {
    ok: true,
    probeResult: raw.probeResult ?? null,
  };
}
