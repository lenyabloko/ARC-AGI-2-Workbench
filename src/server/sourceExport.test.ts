import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildSourceArchiveZip,
  collectExportableSourceFiles,
  isSafeSourceExportRelPath,
} from './sourceExport';

test('isSafeSourceExportRelPath keeps source files and .env.example while excluding secrets and caches', () => {
  assert.equal(isSafeSourceExportRelPath('src/App.tsx'), true);
  assert.equal(isSafeSourceExportRelPath('package.json'), true);
  assert.equal(isSafeSourceExportRelPath('.env.example'), true);
  assert.equal(isSafeSourceExportRelPath('.env'), false);
  assert.equal(isSafeSourceExportRelPath('.env.local'), false);
  assert.equal(isSafeSourceExportRelPath('node_modules/react/index.js'), false);
  assert.equal(isSafeSourceExportRelPath('arc_repo/r7/decl/brain/closure.py'), false);
  assert.equal(isSafeSourceExportRelPath('.arc_archives/drop.tar.gz'), false);
  assert.equal(isSafeSourceExportRelPath('../secret.txt'), false);
  assert.equal(isSafeSourceExportRelPath('server.log'), false);
});

test('collectExportableSourceFiles and buildSourceArchiveZip produce a valid zip without excluded dirs or .env', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arc_src_export_'));
  try {
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    await fs.mkdir(path.join(tmpDir, '.arc_archives'), { recursive: true });

    await fs.writeFile(path.join(tmpDir, 'package.json'), '{"name":"test"}\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env.example'), 'GEMINI_API_KEY="MY_GEMINI_API_KEY"\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.env'), 'GEMINI_API_KEY="REAL_SECRET"\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'node_modules', 'pkg', 'a.js'), 'x', 'utf8');
    await fs.writeFile(path.join(tmpDir, '.arc_archives', 'a.tar.gz'), 'x', 'utf8');

    const files = await collectExportableSourceFiles(tmpDir);
    assert.deepEqual(files, ['.env.example', 'package.json', 'src/index.ts']);

    const zipBuf = await buildSourceArchiveZip(tmpDir);
    assert.ok(zipBuf.length > 50);
    // Standard ZIP local file header magic bytes: PK\x03\x04
    assert.equal(zipBuf[0], 0x50);
    assert.equal(zipBuf[1], 0x4b);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
