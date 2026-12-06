import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import fsPromises from 'fs/promises';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';
import { ArcTask, NativeProgramVariantKind } from './src/arc/types';
import { Arc2Split, loadArc2DatasetTasks, loadArc2TaskById } from './src/server/arc2Dataset';
import {
  ensureNativePythonRuntime,
  inspectNativeSceneGraph,
  probeNativeLexicon,
  runNativeClingoTask,
} from './src/server/nativeRunner';
import {
  ensureNativeWorkSymlink,
  extractTarGzSafely,
  loadNativeTaskCatalogAndProgram,
  REPO_ARCHIVES_DIR,
  REPO_WORKSPACE_DIR,
  resolveSafeRepoPath,
  scanExtractedRepo,
} from './src/server/repoArchive';
import { buildSourceArchiveZip } from './src/server/sourceExport';
import { downloadGitHubRepoTarball, parseGitHubRepoInput } from './src/server/githubSync';
import { runProgramSynthesisLoop } from './src/server/solver';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '5mb' }));

  // Ensure /home/claude/work symlink exists if arc_repo is already present on startup
  await ensureNativeWorkSymlink(REPO_WORKSPACE_DIR).catch(() => undefined);
  // Warm/bootstrap required Python r7 dependencies (clingo, networkx, numpy, etc.) in background
  void ensureNativePythonRuntime().catch((err) => {
    console.warn('Background native Python runtime check failed:', err instanceof Error ? err.message : err);
  });

  app.get('/api/health', (_req, res) => {
    const hasKey =
      Boolean(process.env.GEMINI_API_KEY) && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY';
    res.json({ ok: true, geminiConfigured: hasKey });
  });

  app.get('/api/export-source', async (_req, res) => {
    try {
      const zipBuffer = await buildSourceArchiveZip(__dirname);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="arc-agi-2-workbench-source.zip"'
      );
      res.setHeader('Content-Length', String(zipBuffer.length));
      return res.send(zipBuffer);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to export source archive.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/repo/status', async (_req, res) => {
    try {
      const result = await scanExtractedRepo(REPO_WORKSPACE_DIR);
      return res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to inspect synced repository.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/repo/file', async (req, res) => {
    try {
      const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
      if (!rawPath.trim()) {
        return res.status(400).json({ error: 'Query parameter "path" is required.' });
      }
      const safePath = resolveSafeRepoPath(REPO_WORKSPACE_DIR, rawPath);
      const stat = await fsPromises.stat(safePath);
      if (!stat.isFile()) {
        return res.status(404).json({ error: 'Requested repo path is not a file.' });
      }
      if (stat.size > 1_000_000) {
        return res.status(413).json({ error: 'File exceeds 1 MB inline preview limit.' });
      }
      const content = await fsPromises.readFile(safePath, 'utf8');
      return res.json({ path: rawPath, content, sizeBytes: stat.size });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to read repo file.';
      const status = message.includes('escapes') ? 403 : 404;
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/repo/upload-archive', async (req, res) => {
    const rawName = String(req.headers['x-archive-name'] || 'repository.tar.gz');
    const cleanName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'repository.tar.gz';
    if (!/\.(tar\.gz|tgz)$/i.test(cleanName)) {
      return res.status(400).json({ error: 'Only .tar.gz or .tgz archives are supported.' });
    }

    const tmpArchive = path.join(os.tmpdir(), `arc_upload_${Date.now()}_${cleanName}`);
    let receivedBytes = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(tmpArchive);
        let aborted = false;

        const fail = (err: Error) => {
          if (aborted) return;
          aborted = true;
          out.destroy();
          reject(err);
        };

        req.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_ARCHIVE_BYTES) {
            fail(new Error('Archive exceeds 250 MB upload limit.'));
          }
        });
        req.on('error', (err) => fail(err));
        out.on('error', (err) => fail(err));
        out.on('finish', () => {
          if (!aborted) resolve();
        });
        req.pipe(out);
      });

      if (receivedBytes === 0) {
        return res.status(400).json({ error: 'Uploaded archive was empty.' });
      }

      const extracted = await extractTarGzSafely(tmpArchive, {
        repoRoot: REPO_WORKSPACE_DIR,
        sourceName: cleanName,
        sourceType: 'upload',
        preserveArchivesDir: REPO_ARCHIVES_DIR,
      });
      return res.json(extracted);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to unpack uploaded archive.';
      return res.status(400).json({ error: message });
    } finally {
      await fsPromises.unlink(tmpArchive).catch(() => undefined);
    }
  });

  app.post('/api/repo/upload-chunk', async (req, res) => {
    const rawName = String(req.headers['x-archive-name'] || 'repository.tar.gz');
    const cleanName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'repository.tar.gz';
    const uploadId = String(req.headers['x-upload-id'] || '');
    const chunkIndex = Number(req.headers['x-chunk-index']);
    const totalChunks = Number(req.headers['x-total-chunks']);

    if (!/\.(tar\.gz|tgz)$/i.test(cleanName)) {
      return res.status(400).json({ error: 'Only .tar.gz or .tgz archives are supported.' });
    }
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      return res.status(400).json({ error: 'Invalid upload identifier.' });
    }
    if (
      !Number.isInteger(chunkIndex) ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > 128 ||
      chunkIndex < 0 ||
      chunkIndex >= totalChunks
    ) {
      return res.status(400).json({ error: 'Invalid chunk index or count.' });
    }

    const tmpArchive = path.join(os.tmpdir(), `arc_chunked_${uploadId}.tar.gz`);
    const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
    let chunkBytes = 0;

    try {
      const buffers: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        let aborted = false;
        const fail = (err: Error) => {
          if (aborted) return;
          aborted = true;
          reject(err);
        };
        req.on('data', (chunk: Buffer) => {
          chunkBytes += chunk.length;
          if (chunkBytes > MAX_CHUNK_BYTES) {
            fail(new Error('Chunk exceeds 16 MB limit.'));
            return;
          }
          buffers.push(chunk);
        });
        req.on('error', fail);
        req.on('end', () => {
          if (!aborted) resolve();
        });
      });

      const payloadBuf = Buffer.concat(buffers);
      if (chunkIndex === 0) {
        await fsPromises.writeFile(tmpArchive, payloadBuf);
      } else {
        await fsPromises.appendFile(tmpArchive, payloadBuf);
      }

      const stat = await fsPromises.stat(tmpArchive);
      if (stat.size > MAX_ARCHIVE_BYTES) {
        await fsPromises.unlink(tmpArchive).catch(() => undefined);
        return res.status(413).json({ error: 'Combined archive exceeds 250 MB limit.' });
      }

      if (chunkIndex + 1 < totalChunks) {
        return res.json({ ok: true, chunkIndex, totalChunks, bytesWritten: stat.size });
      }

      try {
        const extracted = await extractTarGzSafely(tmpArchive, {
          repoRoot: REPO_WORKSPACE_DIR,
          sourceName: cleanName,
          sourceType: 'upload',
          preserveArchivesDir: REPO_ARCHIVES_DIR,
        });
        return res.json(extracted);
      } finally {
        await fsPromises.unlink(tmpArchive).catch(() => undefined);
      }
    } catch (err) {
      await fsPromises.unlink(tmpArchive).catch(() => undefined);
      const message = err instanceof Error ? err.message : 'Chunk upload failed.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/repo/sync-drive-archive', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Google Drive Bearer token is required.' });
    }

    const { fileId, fileName } = (req.body ?? {}) as { fileId?: string; fileName?: string };
    if (!fileId || !/^[a-zA-Z0-9_-]{4,128}$/.test(fileId)) {
      return res.status(400).json({ error: 'Valid Google Drive fileId is required.' });
    }

    const cleanName = path.basename(fileName || 'drive_archive.tar.gz').replace(/[^a-zA-Z0-9._-]/g, '_');
    const tmpArchive = path.join(os.tmpdir(), `arc_drive_${Date.now()}_${cleanName}`);

    try {
      const driveRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        {
          headers: { Authorization: authHeader },
        }
      );

      if (!driveRes.ok || !driveRes.body) {
        const errText = await driveRes.text().catch(() => '');
        return res.status(driveRes.status || 502).json({
          error: errText || `Failed to download archive from Google Drive (${driveRes.status}).`,
        });
      }

      const nodeStream = Readable.fromWeb(driveRes.body as import('stream/web').ReadableStream<Uint8Array>);
      await pipeline(nodeStream, fs.createWriteStream(tmpArchive));

      const extracted = await extractTarGzSafely(tmpArchive, {
        repoRoot: REPO_WORKSPACE_DIR,
        sourceName: cleanName,
        sourceType: 'drive',
        preserveArchivesDir: REPO_ARCHIVES_DIR,
      });
      return res.json(extracted);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to sync Drive archive.';
      return res.status(500).json({ error: message });
    } finally {
      await fsPromises.unlink(tmpArchive).catch(() => undefined);
    }
  });

  app.post('/api/repo/sync-github', async (req, res) => {
    const { repoUrl, ref } = (req.body ?? {}) as { repoUrl?: string; ref?: string };
    if (typeof repoUrl !== 'string' || !repoUrl.trim()) {
      return res.status(400).json({ error: 'GitHub repository URL or owner/repo is required.' });
    }

    let spec: ReturnType<typeof parseGitHubRepoInput>;
    try {
      spec = parseGitHubRepoInput(repoUrl, typeof ref === 'string' ? ref : undefined);
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid GitHub repository reference.',
      });
    }

    const tmpArchive = path.join(os.tmpdir(), `arc_gh_${Date.now()}_${spec.archiveFilename}`);

    try {
      await downloadGitHubRepoTarball(spec, {
        destPath: tmpArchive,
        token: process.env.GITHUB_TOKEN,
        maxBytes: MAX_ARCHIVE_BYTES,
      });

      const extracted = await extractTarGzSafely(tmpArchive, {
        repoRoot: REPO_WORKSPACE_DIR,
        sourceName: spec.sourceLabel,
        sourceType: 'github',
        preserveArchivesDir: REPO_ARCHIVES_DIR,
      });
      return res.json(extracted);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to sync GitHub repository.';
      const status = message.includes('not found') ? 404 : message.includes('rejected') ? 403 : 502;
      return res.status(status).json({ error: message });
    } finally {
      await fsPromises.unlink(tmpArchive).catch(() => undefined);
    }
  });

  app.get('/api/native/program/:taskId', async (req, res) => {
    try {
      const entry = await loadNativeTaskCatalogAndProgram(REPO_WORKSPACE_DIR, req.params.taskId);
      if (!entry) {
        return res.status(404).json({ error: `No native r7 program found for task ${req.params.taskId}.` });
      }
      return res.json(entry);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load native program.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/native/run', async (req, res) => {
    try {
      const { task, lpCode, lexiconCode, variant, abstraction } = req.body as {
        task?: ArcTask;
        lpCode?: string;
        lexiconCode?: string;
        variant?: NativeProgramVariantKind;
        abstraction?: string;
      };
      if (!task || !Array.isArray(task.train) || !Array.isArray(task.test) || typeof lpCode !== 'string') {
        return res.status(400).json({ error: 'Request must include a valid ARC task and native .lp code.' });
      }
      const result = await runNativeClingoTask({
        task,
        lpCode,
        lexiconCode,
        variant,
        abstraction,
      });
      return res.json(result);
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode) || 500
          : 500;
      const message = err instanceof Error ? err.message : 'Native r7 execution failed.';
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/native/scene', async (req, res) => {
    try {
      const { task, gridKey, abstraction, lpCode, lexiconCode, variant } = req.body as {
        task?: ArcTask;
        gridKey?: string;
        abstraction?: string;
        lpCode?: string;
        lexiconCode?: string;
        variant?: NativeProgramVariantKind;
      };
      if (!task || !Array.isArray(task.train) || !Array.isArray(task.test)) {
        return res.status(400).json({ error: 'Request must include a valid ARC task.' });
      }
      const scene = await inspectNativeSceneGraph({
        task,
        gridKey: gridKey || 'd0_in',
        abstraction: abstraction || 'auto',
        lpCode,
        lexiconCode,
        variant,
      });
      return res.json(scene);
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode) || 500
          : 500;
      const message = err instanceof Error ? err.message : 'Failed to inspect ARCGraph_v2 scene.';
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/native/probe', async (req, res) => {
    try {
      const { task, lpCode, lexiconCode, abstraction } = req.body as {
        task?: ArcTask;
        lpCode?: string;
        lexiconCode?: string;
        abstraction?: string;
      };
      if (!task || typeof lpCode !== 'string') {
        return res.status(400).json({ error: 'Request must include task and lpCode.' });
      }
      const probe = await probeNativeLexicon({
        task,
        lpCode,
        lexiconCode,
        abstraction,
      });
      return res.json(probe);
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode) || 500
          : 500;
      const message = err instanceof Error ? err.message : 'Lexicon probe failed.';
      return res.status(status).json({ error: message });
    }
  });

  app.get('/api/arc2/dataset', async (req, res) => {
    try {
      const rawSplit = String(req.query.split || 'evaluation').toLowerCase();
      const split: Arc2Split = rawSplit === 'training' ? 'training' : 'evaluation';
      const offset = req.query.offset ? Math.max(0, Number(req.query.offset) || 0) : 0;
      const limit = req.query.limit ? Math.max(1, Number(req.query.limit)) : undefined;

      const dataset = await loadArc2DatasetTasks({ split, offset, limit });
      return res.json(dataset);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load ARC-AGI-2 dataset.';
      return res.status(502).json({ error: message });
    }
  });

  app.get('/api/arc2/task/:id', async (req, res) => {
    try {
      const result = await loadArc2TaskById(req.params.id);
      return res.json(result);
    } catch (err: unknown) {
      const status =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode) || 502
          : 502;
      const message = err instanceof Error ? err.message : 'Failed to load ARC-AGI-2 task.';
      return res.status(status).json({ error: message });
    }
  });

  app.post('/api/solve', async (req, res) => {
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        ac.abort();
      }
    };
    res.on('close', onClose);

    try {
      const {
        task,
        maxRounds,
        userHint,
        abstraction,
        variant,
        lpCode,
        lexiconCode,
        repoContext,
        thinkingLevel,
      } = req.body as {
        task?: ArcTask;
        maxRounds?: number;
        userHint?: string;
        abstraction?: string;
        variant?: NativeProgramVariantKind;
        lpCode?: string;
        lexiconCode?: string;
        thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
        repoContext?: Array<{ path: string; content: string }>;
      };
      if (!task || !Array.isArray(task.train) || task.train.length === 0 || !Array.isArray(task.test)) {
        return res.status(400).json({ error: 'A valid ARC-AGI-2 task with train and test pairs is required.' });
      }

      const result = await runProgramSynthesisLoop({
        task,
        maxRounds,
        userHint,
        abstraction,
        variant,
        lpCode,
        lexiconCode,
        repoContext,
        thinkingLevel,
        signal: ac.signal,
      });
      return res.json(result);
    } catch (err: unknown) {
      if (ac.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        if (!res.headersSent) {
          return res.status(499).json({ error: 'Synthesis cancelled by client.' });
        }
        return;
      }

      const status =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode) || 500
          : 500;
      const retryAfterMs =
        typeof err === 'object' && err !== null && 'retryAfterMs' in err
          ? Number((err as { retryAfterMs?: number }).retryAfterMs) || 30_000
          : 30_000;
      const rawMessage = err instanceof Error ? err.message : String(err);

      if (rawMessage.includes('PERMISSION_DENIED') || rawMessage.includes('API_KEY_INVALID')) {
        return res.status(403).json({
          error:
            'Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings > Secrets.',
        });
      }
      if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
        res.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
        return res.status(429).json({
          code: 'RATE_LIMIT',
          retryAfterMs,
          error:
            'Gemini API rate limit reached. Wait a moment and retry, reduce Workers to 1, or check your quota in Settings > Secrets.',
        });
      }
      return res.status(status).json({ error: rawMessage || 'Synthesis failed.' });
    } finally {
      res.off('close', onClose);
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`ARC-AGI-2 Workbench listening on http://localhost:${PORT}`);
  });
  server.requestTimeout = 360_000;
}

startServer();
