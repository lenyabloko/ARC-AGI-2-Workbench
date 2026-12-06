import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_REPO_DRIVE_PATH,
  findLatestRepoArchive,
  findRepoArchiveSyncPlan,
} from './driveHelpers';

test('DEFAULT_REPO_DRIVE_PATH targets My Drive\\arc_backup\\arc_extended_arga\\docs', () => {
  assert.deepEqual(DEFAULT_REPO_DRIVE_PATH, ['arc_backup', 'arc_extended_arga', 'docs']);
});

test('findLatestRepoArchive prioritizes repository_work*.tar.gz over drop_store*.tar.gz and older archives', () => {
  const picked = findLatestRepoArchive([
    {
      id: '1',
      name: 'docs_notes.md',
      mimeType: 'text/markdown',
      modifiedTime: '2026-12-03T01:00:00Z',
    },
    {
      id: '2',
      name: 'drop_store_1202_1845.tar.gz',
      mimeType: 'application/gzip',
      modifiedTime: '2026-12-02T23:55:00Z',
    },
    {
      id: '3',
      name: 'repository_work_1202_1900.tar.gz',
      mimeType: 'application/gzip',
      modifiedTime: '2026-12-02T23:00:00Z',
    },
    {
      id: '4',
      name: 'repository_work_1202_1500.tar.gz',
      mimeType: 'application/gzip',
      modifiedTime: '2026-12-02T19:00:00Z',
    },
  ]);

  assert.equal(picked?.id, '3');
  assert.equal(picked?.name, 'repository_work_1202_1900.tar.gz');

  const dropFallback = findLatestRepoArchive([
    {
      id: '10',
      name: 'drop_store_1202_1845.tar.gz',
      mimeType: 'application/gzip',
      modifiedTime: '2026-12-02T23:55:00Z',
    },
    {
      id: '11',
      name: 'other_backup.tgz',
      mimeType: 'application/gzip',
      modifiedTime: '2026-12-03T00:00:00Z',
    },
  ]);
  assert.equal(dropFallback?.id, '10');
});

test('findRepoArchiveSyncPlan pairs latest repository_work base with newer drop_* and code_notes overlays in chronological order', () => {
  const plan = findRepoArchiveSyncPlan([
    { id: 'old_drop', name: 'drop_store_1202_1845.tar.gz', mimeType: 'application/gzip' },
    { id: 'base', name: 'repository_work_1202_1900.tar.gz', mimeType: 'application/gzip' },
    { id: 'att_drop', name: 'drop_attention_1203_1630.tar.gz', mimeType: 'application/gzip' },
    { id: 'new_code', name: 'code_notes_1203_2030.tar.gz', mimeType: 'application/gzip' },
    { id: 'new_drop', name: 'drop_store_1203_0011.tar.gz', mimeType: 'application/gzip' },
  ]);

  assert.equal(plan.base?.id, 'base');
  assert.deepEqual(
    plan.overlays.map((o) => o.id),
    ['new_drop', 'att_drop', 'new_code']
  );
});

