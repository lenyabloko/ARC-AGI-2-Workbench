import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.aistudio',
  '.playwright-cli',
  'arc_repo',
  '.arc_archives',
  '.pylibs',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.venv',
  'venv',
]);

const EXCLUDED_FILES = new Set([
  '.DS_Store',
  'div',
]);

export function isSafeSourceExportRelPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) return false;

  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return false;
  if (segments.some((seg) => seg === '..' || seg === '.')) return false;

  for (let i = 0; i < segments.length - 1; i++) {
    if (EXCLUDED_DIRS.has(segments[i])) return false;
  }

  const base = segments[segments.length - 1];
  if (EXCLUDED_DIRS.has(base) || EXCLUDED_FILES.has(base)) return false;
  if (base.endsWith('.log')) return false;

  // Never include real secret .env files — keep only .env.example
  if ((base === '.env' || base.startsWith('.env.')) && base !== '.env.example') {
    return false;
  }

  return true;
}

export async function collectExportableSourceFiles(rootDir: string): Promise<string[]> {
  const resolvedRoot = path.resolve(rootDir);
  const collected: string[] = [];

  async function walk(absDir: string, relPrefix: string): Promise<void> {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        await walk(path.join(absDir, entry.name), rel);
      } else if (entry.isFile()) {
        if (!isSafeSourceExportRelPath(rel)) continue;
        collected.push(rel);
      }
    }
  }

  await walk(resolvedRoot, '');
  return collected.sort((a, b) => a.localeCompare(b));
}

export async function buildSourceArchiveZip(rootDir: string): Promise<Buffer> {
  const resolvedRoot = path.resolve(rootDir);
  const files = await collectExportableSourceFiles(resolvedRoot);

  const pythonScript = [
    'import io, json, os, sys, zipfile',
    'payload = json.load(sys.stdin)',
    'root = payload["root"]',
    'files = payload["files"]',
    'buf = io.BytesIO()',
    'with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:',
    '    for rel in files:',
    '        full = os.path.realpath(os.path.join(root, rel))',
    '        if full != os.path.realpath(root) and not full.startswith(os.path.realpath(root) + os.sep):',
    '            continue',
    '        if os.path.isfile(full):',
    '            zf.write(full, arcname=rel)',
    'sys.stdout.buffer.write(buf.getvalue())',
  ].join('\n');

  return new Promise<Buffer>((resolve, reject) => {
    const proc = spawn('python3', ['-s', '-c', pythonScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    proc.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code !== 0) {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim();
        reject(new Error(msg || `Zip export failed with exit code ${code}`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });

    proc.stdin.end(JSON.stringify({ root: resolvedRoot, files }));
  });
}
