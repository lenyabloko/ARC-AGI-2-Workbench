import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { formatIpynbAsReadableText } from '../arc/arga';
import { parseArcTaskJson } from '../arc/engine';
import {
  ArcTask,
  NativeTaskCatalogEntry,
  NativeTaskProgramVariant,
  RepoFileItem,
} from '../arc/types';

const execFileAsync = promisify(execFile);

export const REPO_WORKSPACE_DIR = path.resolve(process.cwd(), 'arc_repo');
export const REPO_ARCHIVES_DIR = path.resolve(process.cwd(), '.arc_archives');
const MANIFEST_FILENAME = '.arc_repo_manifest.json';
const CLAUDE_WORK_SYMLINK = '/home/claude/work';

export const INDEXABLE_REPO_EXTENSIONS = new Set([
  'py',
  'lp',
  'asp',
  'clingo',
  'md',
  'txt',
  'ipynb',
  'yaml',
  'yml',
  'toml',
  'cfg',
  'ini',
  'sh',
  'ts',
  'js',
  'csv',
]);

const SKIP_DIRS = new Set([
  '__pycache__',
  '.git',
  'node_modules',
  '.pytest_cache',
  '.mypy_cache',
  '.venv',
  'venv',
]);

export const NATIVE_ABSTRACTION_DESCRIPTIONS: Record<string, string> = {
  film: 'Whole non-background connected components + background objects',
  nbccg: '4-connected monochromatic objects (no background)',
  nbccg8: '8-connected monochromatic objects (no background)',
  mcccg: '8-connected multicolor non-background components',
  mcccg4: '4-connected multicolor non-background components',
  mcccg_no_diag: 'Multicolor components excluding diagonal touch only',
  na: 'Pixels / atomic canvas cells',
  quad: 'Quadrant partitioning + contained objects',
  ccg: 'Full connected component graph (including background)',
  nbvcg: 'Vertical stripes / columns of non-background pixels',
  nbhcg: 'Horizontal stripes / rows of non-background pixels',
  rnbccg: 'Rectangular-box normalized 4-connected objects',
  rnbccg8: 'Rectangular-box normalized 8-connected objects',
  holes: 'Object interiors & enclosed hole topology',
  frame: 'Frame-touching border objects + interior tokens',
  parts: 'Hierarchical whole + constituent part decomposition',
  single: 'Single unified foreground object abstraction',
  div: 'Divider-split subgrid regions',
  grid_cell: 'Regular grid lattice cells',
  color_layer: 'Per-color planar layers',
  shape_class: 'Canonical shape equivalence classes',
  mirror: 'Symmetry axis paired components',
};

export interface NativeRepoPaths {
  workDir: string;
  r7Dir: string;
  arcgraphV2Dir: string;
  brainDir: string;
  fusedDir: string;
  arcDir: string;
  roomsRpDir: string;
  roomsSceneDir: string;
  pageDir: string | null;
  hasFullRuntime: boolean;
  missingRuntimeFiles: string[];
}

export interface RepoWorkspaceStatus {
  synced: boolean;
  hasNativeR7?: boolean;
  missingRuntimeFiles?: string[];
  runtimeNotice?: string;
  sourceName?: string;
  baseSourceName?: string;
  overlaySourceNames?: string[];
  sourceType?: 'drive' | 'upload' | 'github';
  syncedAt?: string;
  totalFiles: number;
  topDirs: string[];
  countsByExt: Record<string, number>;
  repoRoot: string;
}

export interface RepoExtractionResult {
  status: RepoWorkspaceStatus;
  hasNativeR7: boolean;
  repoFiles: RepoFileItem[];
  tasks: ArcTask[];
  nativeCatalog: Record<string, NativeTaskCatalogEntry>;
  abstractions: Array<{ id: string; description: string }>;
}

export function getFileExtension(name: string): string {
  const lower = name.toLowerCase();
  const parts = lower.split('.');
  return parts.length > 1 ? parts.pop()! : '';
}

export function validateTarEntries(entries: string[]): void {
  for (const rawEntry of entries) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    if (entry.includes('\0')) {
      throw new Error('Archive entry contains invalid null byte.');
    }
    if (entry.startsWith('/') || entry.startsWith('\\')) {
      throw new Error(`Unsafe absolute path in archive: ${entry}`);
    }
    const normalized = entry.replace(/\\/g, '/');
    const segments = normalized.split('/').filter(Boolean);
    if (segments.some((seg) => seg === '..')) {
      throw new Error(`Unsafe parent directory traversal in archive: ${entry}`);
    }
  }
}

export function resolveSafeRepoPath(repoRoot: string, relPath: string): string {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(resolvedRoot, cleanRel);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Requested path escapes repository root.');
  }
  return resolvedTarget;
}

async function isDir(p: string): Promise<boolean> {
  return fs
    .stat(p)
    .then((s) => s.isDirectory())
    .catch(() => false);
}

async function isFile(p: string): Promise<boolean> {
  return fs
    .stat(p)
    .then((s) => s.isFile())
    .catch(() => false);
}

export async function resolveNativeRepoPaths(
  repoRoot: string = REPO_WORKSPACE_DIR
): Promise<NativeRepoPaths | null> {
  const candidateWorkDirs: string[] = [
    path.join(repoRoot, 'work'),
    repoRoot,
  ];

  // Also check 1 wrapper directory deep if tar was packed with an outer folder
  const topEntries = await fs.readdir(repoRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of topEntries) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) {
      candidateWorkDirs.push(path.join(repoRoot, entry.name, 'work'));
      candidateWorkDirs.push(path.join(repoRoot, entry.name));
    }
  }

  for (const workDir of candidateWorkDirs) {
    const r7Dir = path.join(workDir, 'r7');
    const brainDir = path.join(r7Dir, 'decl', 'brain');
    if ((await isDir(r7Dir)) && (await isDir(brainDir))) {
      const arcgraphV2Dir = path.join(r7Dir, 'arcgraph_v2');
      const hasHandler =
        (await isFile(path.join(arcgraphV2Dir, 'graph_diff.py'))) ||
        (await isFile(path.join(brainDir, 'graph_diff.py'))) ||
        (await isFile(path.join(brainDir, 'handler_server.py')));
      const hasGolHandler = await isFile(path.join(brainDir, 'gol_handler.py'));
      const hasGolBrain = await isFile(path.join(brainDir, 'gol_brain.py'));

      const missingRuntimeFiles: string[] = [];
      if (!hasHandler) missingRuntimeFiles.push('r7/arcgraph_v2/graph_diff.py');
      if (!hasGolHandler) missingRuntimeFiles.push('r7/decl/brain/gol_handler.py');
      if (!hasGolBrain) missingRuntimeFiles.push('r7/decl/brain/gol_brain.py');

      const pageCandidate = path.join(workDir, 'page');
      return {
        workDir,
        r7Dir,
        arcgraphV2Dir,
        brainDir,
        fusedDir: path.join(brainDir, 'fused'),
        arcDir: path.join(r7Dir, 'decl', 'asp2', 'arc'),
        roomsRpDir: path.join(brainDir, 'rooms_rp'),
        roomsSceneDir: path.join(brainDir, 'rooms_scene'),
        pageDir: (await isDir(pageCandidate)) ? pageCandidate : null,
        hasFullRuntime: missingRuntimeFiles.length === 0,
        missingRuntimeFiles,
      };
    }
  }

  return null;
}

export async function ensureNativeWorkSymlink(
  repoRoot: string = REPO_WORKSPACE_DIR
): Promise<NativeRepoPaths | null> {
  const nativePaths = await resolveNativeRepoPaths(repoRoot);
  if (!nativePaths) return null;

  try {
    await fs.mkdir(path.dirname(CLAUDE_WORK_SYMLINK), { recursive: true });
    const existing = await fs.lstat(CLAUDE_WORK_SYMLINK).catch(() => null);
    if (existing) {
      if (existing.isSymbolicLink()) {
        const currentTarget = await fs.readlink(CLAUDE_WORK_SYMLINK).catch(() => '');
        if (path.resolve(currentTarget) === path.resolve(nativePaths.workDir)) {
          return nativePaths;
        }
        await fs.unlink(CLAUDE_WORK_SYMLINK);
      } else if (existing.isDirectory()) {
        const inner = await fs.readdir(CLAUDE_WORK_SYMLINK).catch(() => ['nonempty']);
        if (inner.length === 0) {
          await fs.rmdir(CLAUDE_WORK_SYMLINK);
        } else {
          // Leave non-empty real directory untouched; python_bridge adds workDir to sys.path anyway
          return nativePaths;
        }
      }
    }
    await fs.symlink(nativePaths.workDir, CLAUDE_WORK_SYMLINK);
  } catch {
    // Non-fatal in read-only or restricted sandboxes; native_bridge.py resolves workDir dynamically too
  }

  return nativePaths;
}

export function extractLpReads(lpCode: string): string[] {
  const reads = new Set<string>();
  const re = /\bread\s*\(\s*[^,)]+\s*,\s*[^,)]+\s*,\s*([a-zA-Z0-9_'"-]+)(?:\s*,\s*[^)]+)?\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(lpCode)) !== null) {
    const rel = match[1].replace(/^['"]|['"]$/g, '').trim();
    if (rel && !/^[A-Z_]/.test(rel)) {
      reads.add(rel);
    }
  }
  return Array.from(reads);
}

export function extractLpWords(lpCode: string): string[] {
  const words = new Set<string>();
  const lines = lpCode.split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*%\s*words\s*:\s*(.+)$/i);
    if (match) {
      for (const token of match[1].split(/[,\s]+/)) {
        const clean = token.trim();
        if (clean) words.add(clean);
      }
    }
  }
  return Array.from(words);
}

async function listTarEntries(archivePath: string): Promise<string[]> {
  const { stdout } = await execFileAsync('tar', ['-tzf', archivePath], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function isIncrementalPatchArchive(entries: string[], sourceName: string): boolean {
  const baseName = path.basename(sourceName).toLowerCase();
  if (baseName.startsWith('drop_') || baseName.startsWith('code_notes')) return true;
  const hasGolBrain = entries.some((e) => /(?:^|\/)gol_brain\.py$/i.test(e));
  const hasBaseHandler = entries.some((e) =>
    /(?:^|\/)(?:graph_diff|gol_handler|handler_server)\.py$/i.test(e)
  );
  const hasTaskGrids = entries.some((e) => /(?:^|\/)decl\/asp2\/arc\/[^/]+\.json$/i.test(e));
  return !hasBaseHandler || !hasGolBrain || !hasTaskGrids;
}

export async function preserveArchiveSnapshot(
  archivePath: string,
  sourceName: string,
  archivesDir: string = REPO_ARCHIVES_DIR,
  maxKeep = 6
): Promise<string> {
  await fs.mkdir(archivesDir, { recursive: true });
  const cleanName =
    path.basename(sourceName).replace(/[^a-zA-Z0-9._-]/g, '_') || `archive_${Date.now()}.tar.gz`;
  const destPath = path.join(archivesDir, cleanName);
  await fs.copyFile(archivePath, destPath);

  const entries = await fs.readdir(archivesDir, { withFileTypes: true }).catch(() => []);
  const filesWithMtime = await Promise.all(
    entries
      .filter((e) => e.isFile() && /\.(tar\.gz|tgz)$/i.test(e.name))
      .map(async (e) => {
        const full = path.join(archivesDir, e.name);
        const st = await fs.stat(full).catch(() => null);
        return { full, mtimeMs: st?.mtimeMs ?? 0 };
      })
  );
  filesWithMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const stale of filesWithMtime.slice(maxKeep)) {
    await fs.unlink(stale.full).catch(() => undefined);
  }
  return destPath;
}

export async function extractTarGzSafely(
  archivePath: string,
  options: {
    repoRoot?: string;
    sourceName: string;
    sourceType: 'drive' | 'upload' | 'github';
    preserveArchivesDir?: string;
  }
): Promise<RepoExtractionResult> {
  const repoRoot = options.repoRoot ?? REPO_WORKSPACE_DIR;
  const entries = await listTarEntries(archivePath);
  if (entries.length === 0) {
    throw new Error('Archive appears to be empty.');
  }
  validateTarEntries(entries);
  if (options.preserveArchivesDir) {
    await preserveArchiveSnapshot(archivePath, options.sourceName, options.preserveArchivesDir).catch(
      () => undefined
    );
  }

  const incremental = isIncrementalPatchArchive(entries, options.sourceName);
  const existingManifestRaw = await fs
    .readFile(path.join(repoRoot, MANIFEST_FILENAME), 'utf8')
    .catch(() => null);
  let prevStatus: Partial<RepoWorkspaceStatus> = {};
  if (existingManifestRaw) {
    try {
      prevStatus = JSON.parse(existingManifestRaw) as Partial<RepoWorkspaceStatus>;
    } catch {
      prevStatus = {};
    }
  }

  const parentDir = path.dirname(repoRoot);
  await fs.mkdir(parentDir, { recursive: true });
  const stagingDir = path.join(
    parentDir,
    `.arc_repo_staging_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  );
  await fs.mkdir(stagingDir, { recursive: true });

  try {
    await execFileAsync(
      'tar',
      [
        '-xzf',
        archivePath,
        '-C',
        stagingDir,
        '--no-same-owner',
        '--no-same-permissions',
        '--exclude=.git',
        '--exclude=*/.git',
      ],
      { maxBuffer: 16 * 1024 * 1024 }
    );

    const repoExists = await isDir(repoRoot);
    let baseSourceName = options.sourceName;
    let overlaySourceNames: string[] = [];

    if (incremental && repoExists) {
      // If a GitHub tarball packed everything inside a single <owner>-<repo>-<sha>/ folder,
      // unwrap that single directory so overlays merge directly into the existing workspace.
      let overlaySourceRoot = stagingDir;
      if (options.sourceType === 'github') {
        const stageItems = await fs.readdir(stagingDir, { withFileTypes: true }).catch(() => []);
        const topOnlyDirs = stageItems.filter((d) => d.isDirectory());
        if (stageItems.length === 1 && topOnlyDirs.length === 1) {
          overlaySourceRoot = path.join(stagingDir, topOnlyDirs[0].name);
        }
      }

      // Overlay incremental store/code patch cleanly onto existing base workspace without deleting arcgraph_v2/etc.
      const existingNativePaths = await resolveNativeRepoPaths(repoRoot);
      const stagingHasWorkDir = await isDir(path.join(overlaySourceRoot, 'work'));
      const stagingHasR7OrPage =
        (await isDir(path.join(overlaySourceRoot, 'r7'))) ||
        (await isDir(path.join(overlaySourceRoot, 'page')));
      const overlayTargetDir =
        existingNativePaths &&
        path.basename(existingNativePaths.workDir) === 'work' &&
        !stagingHasWorkDir &&
        stagingHasR7OrPage
          ? existingNativePaths.workDir
          : repoRoot;

      await fs.cp(overlaySourceRoot, overlayTargetDir, { recursive: true, force: true });

      // Apply any removed-file list from r7/notes/MANIFEST*.json inside the patch
      const notesDir = path.join(overlaySourceRoot, stagingHasWorkDir ? 'work/r7/notes' : 'r7/notes');
      const noteFiles = await fs.readdir(notesDir).catch(() => []);
      for (const nf of noteFiles) {
        if (/^MANIFEST.*\.json$/i.test(nf)) {
          const manifestRaw = await fs.readFile(path.join(notesDir, nf), 'utf8').catch(() => null);
          if (manifestRaw) {
            try {
              const parsed = JSON.parse(manifestRaw) as { removed?: unknown };
              if (Array.isArray(parsed.removed)) {
                for (const rel of parsed.removed) {
                  if (typeof rel === 'string' && rel.trim()) {
                    const targetFile = resolveSafeRepoPath(overlayTargetDir, rel);
                    await fs.unlink(targetFile).catch(() => undefined);
                  }
                }
              }
            } catch {
              // ignore malformed store manifest
            }
          }
        }
      }

      await fs.rm(stagingDir, { recursive: true, force: true });
      baseSourceName = prevStatus.baseSourceName || prevStatus.sourceName || options.sourceName;
      overlaySourceNames = Array.from(
        new Set([...(prevStatus.overlaySourceNames ?? []), options.sourceName])
      );
    } else {
      await fs.rm(repoRoot, { recursive: true, force: true });
      await fs.rename(stagingDir, repoRoot);
      if (incremental) {
        overlaySourceNames = [options.sourceName];
      }
    }

    await ensureNativeWorkSymlink(repoRoot);

    const scanResult = await scanExtractedRepo(repoRoot, {
      sourceName: options.sourceName,
      baseSourceName,
      overlaySourceNames,
      sourceType: options.sourceType,
      syncedAt: new Date().toISOString(),
    });

    await fs.writeFile(
      path.join(repoRoot, MANIFEST_FILENAME),
      JSON.stringify(scanResult.status, null, 2),
      'utf8'
    );

    return scanResult;
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

function repoPriorityScore(relPath: string): number {
  const lower = relPath.toLowerCase();
  const base = path.basename(lower);
  let score = 0;
  if (base === 'readme.md' || base === 'readme.txt' || base === 'readme') score += 120;
  if (base === 'barrier.lp' || base === 'lexicon.lp') score += 110;
  if (lower.includes('readme') || lower.includes('reading') || lower.includes('gaps') || lower.includes('notes') || lower.includes('doc')) score += 45;
  if (lower.includes('r7/')) score += 60;
  if (lower.endsWith('.lp') || lower.endsWith('.asp') || lower.endsWith('.clingo')) score += 50;
  if (lower.endsWith('.py')) score += 35;
  if (lower.includes('store') || lower.includes('lexicon') || lower.includes('arga') || lower.includes('dsl')) score += 30;
  if (
    lower.startsWith('old1119/') ||
    lower.includes('/old1119/') ||
    lower.startsWith('v4old/') ||
    lower.includes('/v4old/')
  ) {
    score -= 25;
  }
  return score;
}

async function collectNativeCatalog(
  repoRoot: string,
  paths: NativeRepoPaths | null
): Promise<{
  nativeCatalog: Record<string, NativeTaskCatalogEntry>;
  abstractions: Array<{ id: string; description: string }>;
}> {
  const abstractions = Object.entries(NATIVE_ABSTRACTION_DESCRIPTIONS).map(([id, description]) => ({
    id,
    description,
  }));

  if (!paths) {
    return { nativeCatalog: {}, abstractions };
  }

  const catalog: Record<string, NativeTaskCatalogEntry> = {};

  const getOrCreate = (taskId: string): NativeTaskCatalogEntry => {
    if (!catalog[taskId]) {
      catalog[taskId] = {
        taskId,
        variants: [],
        hasFusedLp: false,
        hasRoom: false,
        hasScene: false,
      };
    }
    return catalog[taskId];
  };

  // 1. Parse fused/abstractions.json
  const absJsonPath = path.join(paths.fusedDir, 'abstractions.json');
  const absRaw = await fs.readFile(absJsonPath, 'utf8').catch(() => null);
  if (absRaw) {
    try {
      const parsed = JSON.parse(absRaw) as Record<string, string>;
      for (const [taskId, absName] of Object.entries(parsed)) {
        if (typeof absName === 'string') {
          const entry = getOrCreate(taskId);
          entry.abstraction = absName;
          entry.abstractionDescription = NATIVE_ABSTRACTION_DESCRIPTIONS[absName];
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  // 2. Parse page/logic_programs.json if present for remaining abstractions/metadata
  if (paths.pageDir) {
    const logicProgsPath = path.join(paths.pageDir, 'logic_programs.json');
    const lpJsonRaw = await fs.readFile(logicProgsPath, 'utf8').catch(() => null);
    if (lpJsonRaw) {
      try {
        const parsed = JSON.parse(lpJsonRaw) as Record<string, unknown> | Array<Record<string, unknown>>;
        const items: Array<Record<string, unknown>> = Array.isArray(parsed)
          ? parsed
          : Object.entries(parsed).map(([k, v]) =>
              v && typeof v === 'object'
                ? { task_id: k, ...(v as Record<string, unknown>) }
                : { task_id: k }
            );
        for (const item of items) {
          const tid = String(item.task_id ?? item.task ?? item.id ?? '').trim();
          if (!tid) continue;
          const abs = typeof item.abstraction === 'string' ? item.abstraction : undefined;
          if (abs) {
            const entry = getOrCreate(tid);
            if (!entry.abstraction) {
              entry.abstraction = abs;
              entry.abstractionDescription = NATIVE_ABSTRACTION_DESCRIPTIONS[abs];
            }
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // 3. Scan fused/tasks/*.lp
  const fusedTasksDir = path.join(paths.fusedDir, 'tasks');
  if (await isDir(fusedTasksDir)) {
    const entries = await fs.readdir(fusedTasksDir, { withFileTypes: true }).catch(() => []);
    for (const d of entries) {
      if (!d.isFile() || !d.name.endsWith('.lp')) continue;
      const taskId = d.name.replace(/\.lp$/i, '');
      const fullPath = path.join(fusedTasksDir, d.name);
      const programCode = await fs.readFile(fullPath, 'utf8').catch(() => null);
      if (programCode === null) continue;
      const entry = getOrCreate(taskId);
      entry.hasFusedLp = true;
      const variant: NativeTaskProgramVariant = {
        variant: 'fused',
        label: 'Fused Store (.lp)',
        programPath: path.relative(repoRoot, fullPath),
        abstraction: entry.abstraction,
        programCode,
        reads: extractLpReads(programCode),
        words: extractLpWords(programCode),
      };
      entry.variants.push(variant);
    }
  }

  // 4. Scan rooms_rp/<taskId>
  if (await isDir(paths.roomsRpDir)) {
    const dirs = await fs.readdir(paths.roomsRpDir, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const taskId = d.name;
      const roomDir = path.join(paths.roomsRpDir, d.name);
      const progPath = path.join(roomDir, 'program.lp');
      if (!(await isFile(progPath))) continue;
      const programCode = await fs.readFile(progPath, 'utf8').catch(() => '');
      const lexPath = path.join(roomDir, 'lexicon.lp');
      const lexiconCode = (await isFile(lexPath))
        ? await fs.readFile(lexPath, 'utf8').catch(() => undefined)
        : undefined;
      const readingPath = path.join(roomDir, 'READING.md');
      const gapsPath = path.join(roomDir, 'GAPS.md');
      const reportPath = path.join(roomDir, 'REPORT.json');
      const readingMd = (await isFile(readingPath))
        ? await fs.readFile(readingPath, 'utf8').catch(() => undefined)
        : undefined;
      const gapsMd = (await isFile(gapsPath))
        ? await fs.readFile(gapsPath, 'utf8').catch(() => undefined)
        : undefined;
      const reportRaw = (await isFile(reportPath))
        ? await fs.readFile(reportPath, 'utf8').catch(() => null)
        : null;
      let reportJson: unknown;
      if (reportRaw) {
        try {
          reportJson = JSON.parse(reportRaw);
        } catch {
          reportJson = undefined;
        }
      }

      const entry = getOrCreate(taskId);
      entry.hasRoom = true;
      const rJsonObj =
        reportJson && typeof reportJson === 'object' ? (reportJson as Record<string, unknown>) : null;
      const roomAbs =
        typeof rJsonObj?.abstraction === 'string' ? rJsonObj.abstraction : entry.abstraction;
      if (!entry.abstraction && roomAbs) {
        entry.abstraction = roomAbs;
        entry.abstractionDescription = NATIVE_ABSTRACTION_DESCRIPTIONS[roomAbs];
      }

      entry.variants.push({
        variant: 'room',
        label: 'Reading Room (rooms_rp)',
        programPath: path.relative(repoRoot, progPath),
        lexiconPath: lexiconCode !== undefined ? path.relative(repoRoot, lexPath) : undefined,
        abstraction: roomAbs,
        programCode,
        lexiconCode,
        reads: extractLpReads(`${lexiconCode ?? ''}\n${programCode}`),
        words: extractLpWords(programCode),
        readingMd,
        gapsMd,
        reportJson,
      });
    }
  }

  // 5. Scan rooms_scene/<taskId>
  if (await isDir(paths.roomsSceneDir)) {
    const dirs = await fs.readdir(paths.roomsSceneDir, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const taskId = d.name;
      const sceneDir = path.join(paths.roomsSceneDir, d.name);
      const progPath = path.join(sceneDir, 'program.lp');
      if (!(await isFile(progPath))) continue;
      const programCode = await fs.readFile(progPath, 'utf8').catch(() => '');
      const lexPath = path.join(sceneDir, 'lexicon.lp');
      const lexiconCode = (await isFile(lexPath))
        ? await fs.readFile(lexPath, 'utf8').catch(() => undefined)
        : undefined;
      const resultPath = path.join(sceneDir, 'RESULT.json');
      const resultRaw = (await isFile(resultPath))
        ? await fs.readFile(resultPath, 'utf8').catch(() => null)
        : null;
      let reportJson: unknown;
      if (resultRaw) {
        try {
          reportJson = JSON.parse(resultRaw);
        } catch {
          reportJson = undefined;
        }
      }

      const entry = getOrCreate(taskId);
      entry.hasScene = true;
      entry.variants.push({
        variant: 'scene',
        label: 'Scene Program (rooms_scene)',
        programPath: path.relative(repoRoot, progPath),
        lexiconPath: lexiconCode !== undefined ? path.relative(repoRoot, lexPath) : undefined,
        abstraction: entry.abstraction,
        programCode,
        lexiconCode,
        reads: extractLpReads(`${lexiconCode ?? ''}\n${programCode}`),
        words: extractLpWords(programCode),
        reportJson,
      });
    }
  }

  return { nativeCatalog: catalog, abstractions };
}

export async function loadNativeTaskCatalogAndProgram(
  repoRoot: string,
  taskId: string
): Promise<NativeTaskCatalogEntry | null> {
  const paths = await resolveNativeRepoPaths(repoRoot);
  const { nativeCatalog } = await collectNativeCatalog(repoRoot, paths);
  return nativeCatalog[taskId] ?? null;
}

export async function scanExtractedRepo(
  repoRoot: string = REPO_WORKSPACE_DIR,
  meta?: {
    sourceName?: string;
    baseSourceName?: string;
    overlaySourceNames?: string[];
    sourceType?: 'drive' | 'upload' | 'github';
    syncedAt?: string;
  }
): Promise<RepoExtractionResult> {
  const abstractionsList = Object.entries(NATIVE_ABSTRACTION_DESCRIPTIONS).map(
    ([id, description]) => ({ id, description })
  );

  const exists = await isDir(repoRoot);
  if (!exists) {
    return {
      status: {
        synced: false,
        hasNativeR7: false,
        totalFiles: 0,
        topDirs: [],
        countsByExt: {},
        repoRoot,
      },
      hasNativeR7: false,
      repoFiles: [],
      tasks: [],
      nativeCatalog: {},
      abstractions: abstractionsList,
    };
  }

  const nativePaths = await ensureNativeWorkSymlink(repoRoot);
  const hasNativeR7 = Boolean(nativePaths?.hasFullRuntime);
  const missingRuntimeFiles = nativePaths?.missingRuntimeFiles ?? [];

  let storedMeta: Partial<RepoWorkspaceStatus> = {};
  if (!meta?.sourceName) {
    const manifestRaw = await fs
      .readFile(path.join(repoRoot, MANIFEST_FILENAME), 'utf8')
      .catch(() => null);
    if (manifestRaw) {
      try {
        storedMeta = JSON.parse(manifestRaw) as Partial<RepoWorkspaceStatus>;
      } catch {
        // Ignore malformed manifest
      }
    }
  }

  const topEntries = await fs.readdir(repoRoot, { withFileTypes: true });
  const topDirs = topEntries
    .filter((d) => d.isDirectory() && !SKIP_DIRS.has(d.name))
    .map((d) => d.name)
    .sort();

  const allFiles: Array<{ absPath: string; relPath: string; size: number; ext: string }> = [];

  async function walk(dirAbs: string, relPrefix: string) {
    const entries = await fs.readdir(dirAbs, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === MANIFEST_FILENAME) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        await walk(path.join(dirAbs, entry.name), nextRel);
      } else if (entry.isFile()) {
        const absPath = path.join(dirAbs, entry.name);
        const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const stat = await fs.stat(absPath).catch(() => null);
        if (!stat) continue;
        allFiles.push({
          absPath,
          relPath,
          size: stat.size,
          ext: getFileExtension(entry.name),
        });
      }
    }
  }

  await walk(repoRoot, '');

  const countsByExt: Record<string, number> = {};
  for (const file of allFiles) {
    const key = file.ext || '(no-ext)';
    countsByExt[key] = (countsByExt[key] ?? 0) + 1;
  }

  const candidateCodeFiles = allFiles
    .filter((f) => INDEXABLE_REPO_EXTENSIONS.has(f.ext) && f.size <= 350_000)
    .sort((a, b) => {
      const diff = repoPriorityScore(b.relPath) - repoPriorityScore(a.relPath);
      return diff !== 0 ? diff : a.relPath.localeCompare(b.relPath);
    });

  const repoFiles: RepoFileItem[] = [];
  for (const file of candidateCodeFiles.slice(0, 180)) {
    const raw = await fs.readFile(file.absPath, 'utf8').catch(() => null);
    if (raw === null) continue;
    const content = file.ext === 'ipynb' ? formatIpynbAsReadableText(raw) : raw;
    const name = path.basename(file.relPath);
    const shouldPin =
      /^readme/i.test(name) ||
      name === 'barrier.lp' ||
      name === 'lexicon.lp' ||
      /arga|abstraction|dsl|store|lexicon|ontology/i.test(file.relPath);
    repoFiles.push({
      id: `repo:${file.relPath}`,
      name,
      path: file.relPath,
      extension: file.ext,
      source: 'local',
      content: content.slice(0, 120_000),
      pinnedForSolver: shouldPin && repoFiles.filter((r) => r.pinnedForSolver).length < 10,
      sizeBytes: file.size,
    });
  }

  const { nativeCatalog, abstractions } = await collectNativeCatalog(repoRoot, nativePaths);

  const jsonFiles = allFiles
    .filter((f) => f.ext === 'json' && f.size <= 4_000_000)
    .filter((f) => {
      const lower = f.relPath.toLowerCase();
      // Skip known non-ARC metadata JSONs for speed
      if (
        lower.endsWith('abstractions.json') ||
        lower.endsWith('report.json') ||
        lower.endsWith('result.json') ||
        lower.endsWith('logic_programs.json') ||
        lower.includes('receipt') ||
        lower.includes('store_cache')
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const aR7 = /asp2\/arc\//i.test(a.relPath) ? 2 : /task|grid|puzzle|arc/i.test(a.relPath) ? 1 : 0;
      const bR7 = /asp2\/arc\//i.test(b.relPath) ? 2 : /task|grid|puzzle|arc/i.test(b.relPath) ? 1 : 0;
      if (aR7 !== bR7) return bR7 - aR7;
      return a.relPath.localeCompare(b.relPath);
    });

  const tasksMap = new Map<string, ArcTask>();
  for (const jf of jsonFiles) {
    const raw = await fs.readFile(jf.absPath, 'utf8').catch(() => null);
    if (!raw) continue;
    try {
      const parsed = parseArcTaskJson(raw, path.basename(jf.relPath), 'local');
      for (const task of parsed) {
        if (!tasksMap.has(task.id)) {
          const cat = nativeCatalog[task.id];
          if (cat?.abstraction) {
            task.category = `r7 · ${cat.abstraction}`;
          }
          tasksMap.set(task.id, task);
        }
      }
    } catch {
      // Non-ARC JSON files are skipped cleanly
    }
  }

  const tasks = Array.from(tasksMap.values()).sort((a, b) => {
    const catA = nativeCatalog[a.id];
    const catB = nativeCatalog[b.id];
    const scoreA = (catA?.hasFusedLp ? 4 : 0) + (catA?.hasRoom ? 2 : 0) + (catA?.hasScene ? 1 : 0);
    const scoreB = (catB?.hasFusedLp ? 4 : 0) + (catB?.hasRoom ? 2 : 0) + (catB?.hasScene ? 1 : 0);
    if (scoreB !== scoreA) return scoreB - scoreA;
    return a.id.localeCompare(b.id);
  });

  const activeSourceName = meta?.sourceName ?? storedMeta.sourceName;
  const baseSourceName = meta?.baseSourceName ?? storedMeta.baseSourceName;
  const overlaySourceNames = meta?.overlaySourceNames ?? storedMeta.overlaySourceNames;
  const runtimeNotice =
    nativePaths && !nativePaths.hasFullRuntime
      ? `Synced archive "${activeSourceName ?? 'archive'}" does not include base r7 runtime modules (${missingRuntimeFiles.join(', ')}). Sync repository_work_1202_1900.tar.gz first — incremental drop_store patches will overlay cleanly without removing base modules.`
      : undefined;

  const status: RepoWorkspaceStatus = {
    synced: true,
    hasNativeR7,
    missingRuntimeFiles: missingRuntimeFiles.length > 0 ? missingRuntimeFiles : undefined,
    runtimeNotice,
    sourceName: activeSourceName,
    baseSourceName,
    overlaySourceNames,
    sourceType: meta?.sourceType ?? storedMeta.sourceType,
    syncedAt: meta?.syncedAt ?? storedMeta.syncedAt,
    totalFiles: allFiles.length,
    topDirs,
    countsByExt,
    repoRoot,
  };

  return {
    status,
    hasNativeR7,
    repoFiles,
    tasks,
    nativeCatalog,
    abstractions,
  };
}
