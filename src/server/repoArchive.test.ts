import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  extractLpReads,
  extractLpWords,
  extractTarGzSafely,
  resolveNativeRepoPaths,
  resolveSafeRepoPath,
  scanExtractedRepo,
  validateTarEntries,
} from './repoArchive';

const execFileAsync = promisify(execFile);

test('validateTarEntries rejects absolute paths and parent traversal', () => {
  assert.doesNotThrow(() => validateTarEntries(['r7/README.md', 'r7/store/lexicon.lp', 'docs/notes.txt']));
  assert.throws(() => validateTarEntries(['/etc/passwd']), /Unsafe absolute path/);
  assert.throws(() => validateTarEntries(['r7/../../escape.py']), /Unsafe parent directory traversal/);
  assert.throws(() => validateTarEntries(['../outside.lp']), /Unsafe parent directory traversal/);
});

test('resolveSafeRepoPath prevents escaping repo root', () => {
  const root = '/tmp/fake_repo_root';
  assert.equal(resolveSafeRepoPath(root, 'r7/solver.lp'), path.join(root, 'r7/solver.lp'));
  assert.throws(() => resolveSafeRepoPath(root, '../../etc/shadow'), /escapes repository root/);
});

test('extractLpReads and extractLpWords parse native r7 .lp relations and % words header', () => {
  const lp = [
    '% words: paint_row, anchor_center',
    '% words: shift_to_border',
    'rule(A) :- read(A, B, aligned_row), read(A, B, contains, whole).',
    'ignore(X) :- read(X, Y, VarRel).',
  ].join('\n');
  assert.deepEqual(extractLpWords(lp), ['paint_row', 'anchor_center', 'shift_to_border']);
  assert.deepEqual(extractLpReads(lp), ['aligned_row', 'contains']);
});

test('extractTarGzSafely extracts native work/r7 catalog, abstractions, fused/room/scene variants, and tasks', async () => {
  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-repo-test-'));
  const srcTree = path.join(tmpBase, 'src_tree');
  const destRepo = path.join(tmpBase, 'arc_repo');
  const archivePath = path.join(tmpBase, 'repository_work_test.tar.gz');

  try {
    const fusedTasksDir = path.join(srcTree, 'work', 'r7', 'decl', 'brain', 'fused', 'tasks');
    const brainDir = path.join(srcTree, 'work', 'r7', 'decl', 'brain');
    const arcgraphV2Dir = path.join(srcTree, 'work', 'r7', 'arcgraph_v2');
    const roomsRpDir = path.join(srcTree, 'work', 'r7', 'decl', 'brain', 'rooms_rp', '007bbfb7');
    const roomsSceneDir = path.join(srcTree, 'work', 'r7', 'decl', 'brain', 'rooms_scene', '007bbfb7');
    const arcDir = path.join(srcTree, 'work', 'r7', 'decl', 'asp2', 'arc');
    const pageDir = path.join(srcTree, 'work', 'page');

    await fs.mkdir(fusedTasksDir, { recursive: true });
    await fs.mkdir(arcgraphV2Dir, { recursive: true });
    await fs.mkdir(roomsRpDir, { recursive: true });
    await fs.mkdir(roomsSceneDir, { recursive: true });
    await fs.mkdir(arcDir, { recursive: true });
    await fs.mkdir(pageDir, { recursive: true });

    await fs.writeFile(path.join(srcTree, 'README.md'), '# arc_extended_arga\nShared ARGA ontology.', 'utf8');
    await fs.writeFile(path.join(arcgraphV2Dir, 'graph_diff.py'), '# graph_diff\n', 'utf8');
    await fs.writeFile(path.join(brainDir, 'gol_handler.py'), '# gol_handler\n', 'utf8');
    await fs.writeFile(path.join(brainDir, 'gol_brain.py'), '# gol_brain v1\n', 'utf8');
    await fs.writeFile(
      path.join(srcTree, 'work', 'r7', 'decl', 'brain', 'fused', 'abstractions.json'),
      JSON.stringify({ '007bbfb7': 'film' }),
      'utf8'
    );
    await fs.writeFile(
      path.join(srcTree, 'work', 'r7', 'decl', 'brain', 'fused', 'barrier.lp'),
      '% native barrier.lp\n',
      'utf8'
    );
    await fs.writeFile(
      path.join(fusedTasksDir, '007bbfb7.lp'),
      '% words: stamp_copy\nemit(R,C,V) :- read(A,B,aligned_row).',
      'utf8'
    );
    await fs.writeFile(
      path.join(roomsRpDir, 'program.lp'),
      'emit(R,C,V) :- read(A,B,touches).',
      'utf8'
    );
    await fs.writeFile(
      path.join(roomsRpDir, 'lexicon.lp'),
      'word(stamp_copy).',
      'utf8'
    );
    await fs.writeFile(
      path.join(roomsRpDir, 'READING.md'),
      'Read all sub-stamps.',
      'utf8'
    );
    await fs.writeFile(
      path.join(roomsSceneDir, 'program.lp'),
      'emit(R,C,V) :- read(A,B,contains).',
      'utf8'
    );
    await fs.writeFile(
      path.join(pageDir, 'logic_programs.json'),
      JSON.stringify({ extra_02: { abstraction: 'quad' } }),
      'utf8'
    );
    await fs.writeFile(
      path.join(arcDir, '007bbfb7.json'),
      JSON.stringify({
        d0_in: { grid: [[0, 1], [1, 0]] },
        d0_out: { grid: [[1, 0], [0, 1]] },
        t0_in: { grid: [[0, 2], [2, 0]] },
      }),
      'utf8'
    );

    await fs.mkdir(path.join(srcTree, '.git'), { recursive: true });
    await fs.writeFile(path.join(srcTree, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');

    await execFileAsync('tar', ['-czf', archivePath, '-C', srcTree, '.']);

    const extracted = await extractTarGzSafely(archivePath, {
      repoRoot: destRepo,
      sourceName: 'repository_work_test.tar.gz',
      sourceType: 'upload',
    });

    assert.equal(extracted.status.synced, true);
    assert.equal(extracted.hasNativeR7, true);
    assert.equal(extracted.status.hasNativeR7, true);
    await assert.rejects(fs.stat(path.join(destRepo, '.git')));
    const nativePaths = await resolveNativeRepoPaths(destRepo);
    assert.ok(nativePaths);
    assert.equal(extracted.tasks.length, 1);
    assert.equal(extracted.tasks[0].id, '007bbfb7');
    const catEntry = extracted.nativeCatalog['007bbfb7'];
    assert.ok(catEntry);
    assert.equal(catEntry.abstraction, 'film');
    assert.equal(catEntry.hasFusedLp, true);
    assert.equal(catEntry.hasRoom, true);
    assert.equal(catEntry.hasScene, true);
    assert.equal(catEntry.variants.length, 3);
    const roomVar = catEntry.variants.find((v) => v.variant === 'room');
    assert.equal(roomVar?.readingMd, 'Read all sub-stamps.');

    const rescanned = await scanExtractedRepo(destRepo);
    assert.equal(rescanned.status.synced, true);
    assert.equal(rescanned.hasNativeR7, true);
    assert.ok(rescanned.nativeCatalog['007bbfb7']);

    // Incremental drop_store overlay (without work/ prefix) overlays into destRepo/work/, preserves base arcgraph_v2, updates gol_brain, and removes obsolete files
    const patchTree = path.join(tmpBase, 'patch_tree');
    const patchArchive = path.join(tmpBase, 'drop_store_1203_0011.tar.gz');
    const destFusedTasksDir = path.join(destRepo, 'work', 'r7', 'decl', 'brain', 'fused', 'tasks');
    await fs.writeFile(
      path.join(destFusedTasksDir, '007bbfb7.run.lp'),
      '% obsolete run.lp\n',
      'utf8'
    );
    await fs.mkdir(path.join(patchTree, 'r7', 'decl', 'brain'), { recursive: true });
    await fs.mkdir(path.join(patchTree, 'r7', 'notes'), { recursive: true });
    await fs.writeFile(
      path.join(patchTree, 'r7', 'decl', 'brain', 'gol_brain.py'),
      '# gol_brain v2\n',
      'utf8'
    );
    await fs.writeFile(
      path.join(patchTree, 'r7', 'notes', 'MANIFEST_store_dec03.json'),
      JSON.stringify({ removed: ['r7/decl/brain/fused/tasks/007bbfb7.run.lp'] }),
      'utf8'
    );
    await execFileAsync('tar', ['-czf', patchArchive, '-C', patchTree, '.']);

    const overlaid = await extractTarGzSafely(patchArchive, {
      repoRoot: destRepo,
      sourceName: 'drop_store_1203_0011.tar.gz',
      sourceType: 'drive',
    });
    assert.equal(overlaid.hasNativeR7, true);
    assert.equal(overlaid.status.baseSourceName, 'repository_work_test.tar.gz');
    assert.deepEqual(overlaid.status.overlaySourceNames, ['drop_store_1203_0011.tar.gz']);
    const updatedBrain = await fs.readFile(
      path.join(destRepo, 'work', 'r7', 'decl', 'brain', 'gol_brain.py'),
      'utf8'
    );
    assert.equal(updatedBrain, '# gol_brain v2\n');
    const keptGraphDiff = await fs.readFile(
      path.join(destRepo, 'work', 'r7', 'arcgraph_v2', 'graph_diff.py'),
      'utf8'
    );
    assert.equal(keptGraphDiff, '# graph_diff\n');
    const removedExists = await fs
      .access(path.join(destFusedTasksDir, '007bbfb7.run.lp'))
      .then(() => true)
      .catch(() => false);
    assert.equal(removedExists, false);

    // Incremental code_notes overlay also preserves base runtime and task grids
    const codeNotesTree = path.join(tmpBase, 'code_notes_tree');
    const codeNotesArchive = path.join(tmpBase, 'code_notes_1203_2030.tar.gz');
    await fs.mkdir(path.join(codeNotesTree, 'r7', 'notes'), { recursive: true });
    await fs.writeFile(
      path.join(codeNotesTree, 'r7', 'notes', 'CODE_NOTES.md'),
      '# Updated architecture notes\n',
      'utf8'
    );
    await execFileAsync('tar', ['-czf', codeNotesArchive, '-C', codeNotesTree, '.']);

    const codeNotesOverlaid = await extractTarGzSafely(codeNotesArchive, {
      repoRoot: destRepo,
      sourceName: 'code_notes_1203_2030.tar.gz',
      sourceType: 'drive',
    });
    assert.equal(codeNotesOverlaid.hasNativeR7, true);
    assert.equal(codeNotesOverlaid.tasks.length, 1);
    const savedNote = await fs.readFile(
      path.join(destRepo, 'work', 'r7', 'notes', 'CODE_NOTES.md'),
      'utf8'
    );
    assert.equal(savedNote, '# Updated architecture notes\n');

    // Unpacking incremental drop_store alone reports hasNativeR7=false + actionable runtimeNotice
    const patchOnlyRepo = path.join(tmpBase, 'patch_only_repo');
    const archivesDir = path.join(tmpBase, '.arc_archives');
    const patchOnly = await extractTarGzSafely(patchArchive, {
      repoRoot: patchOnlyRepo,
      sourceName: 'drop_store_1203_0011.tar.gz',
      sourceType: 'drive',
      preserveArchivesDir: archivesDir,
    });
    await extractTarGzSafely(codeNotesArchive, {
      repoRoot: patchOnlyRepo,
      sourceName: 'code_notes_1203_2030.tar.gz',
      sourceType: 'drive',
      preserveArchivesDir: archivesDir,
    });
    const retained = (await fs.readdir(archivesDir)).sort();
    assert.deepEqual(retained, ['code_notes_1203_2030.tar.gz', 'drop_store_1203_0011.tar.gz']);
    assert.equal(patchOnly.hasNativeR7, false);
    assert.ok(patchOnly.status.missingRuntimeFiles?.includes('r7/arcgraph_v2/graph_diff.py'));
    assert.ok(patchOnly.status.runtimeNotice?.includes('repository_work'));
  } finally {
    await fs.rm(tmpBase, { recursive: true, force: true });
  }
});

