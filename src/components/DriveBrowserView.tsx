import React, { useCallback, useEffect, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Archive,
  ChevronRight,
  Code2,
  Download,
  FileCode2,
  FileJson,
  Folder,
  FolderOpen,
  FolderPlus,
  LogOut,
  Pin,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UploadCloud,
} from 'lucide-react';
import { formatIpynbAsReadableText } from '../arc/arga';
import { parseArcTaskJson } from '../arc/engine';
import { ArcTask, RepoFileItem } from '../arc/types';
import {
  findRepoArchiveSyncPlan,
  isOverlayRepoArchiveName,
} from '../services/driveHelpers';
import {
  createDriveJsonFile,
  DEFAULT_REPO_DRIVE_PATH,
  deleteDriveFile,
  downloadDriveFileText,
  DriveFileItem,
  findDriveFilesByName,
  findLatestRepoArchive,
  getAccessToken,
  googleSignIn,
  listDriveFiles,
  logout,
  resolveDriveFolderPath,
  scanDriveFolderRecursive,
  updateDriveJsonFile,
  uploadDriveBinaryFile,
} from '../services/driveClient';
import { ConfirmDialog } from './ConfirmDialog';
import { GoogleSignInButton } from './GoogleSignInButton';
import { SyncedRepoPayload } from './ImportModal';
import { uploadArchiveChunked } from '../services/repoUpload';

interface DriveBrowserViewProps {
  user: User | null;
  needsAuth: boolean;
  submissionJson: string;
  repoFiles: RepoFileItem[];
  repoStatus: SyncedRepoPayload['status'] | null;
  onAuthChange: (user: User | null, needsAuth: boolean) => void;
  onImportTasks: (tasks: ArcTask[], openFirst?: boolean) => void;
  onUpsertRepoFiles: (files: RepoFileItem[]) => void;
  onTogglePinRepoFile: (fileId: string) => void;
  onRepoSynced: (payload: SyncedRepoPayload) => void;
}

interface FolderCrumb {
  id: string;
  name: string;
}

type PendingMutation =
  | { kind: 'overwrite'; file: DriveFileItem }
  | { kind: 'delete'; file: DriveFileItem }
  | null;

const TEXT_EXTENSIONS = new Set([
  'py',
  'lp',
  'asp',
  'clingo',
  'ipynb',
  'md',
  'txt',
  'json',
  'yaml',
  'yml',
  'toml',
  'cfg',
  'ini',
  'sh',
  'ts',
  'js',
  'csv',
  'log',
]);

function isTarArchiveName(name: string): boolean {
  return /\.(tar\.gz|tgz)$/i.test(name);
}

function getExt(name: string): string {
  const parts = name.toLowerCase().split('.');
  return parts.length > 1 ? parts.pop()! : '';
}

export const DriveBrowserView: React.FC<DriveBrowserViewProps> = ({
  user,
  needsAuth,
  submissionJson,
  repoFiles,
  repoStatus,
  onAuthChange,
  onImportTasks,
  onUpsertRepoFiles,
  onTogglePinRepoFile,
  onRepoSynced,
}) => {
  const [breadcrumbs, setBreadcrumbs] = useState<FolderCrumb[]>([
    { id: 'root', name: 'My Drive' },
  ]);
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [syncingArchiveId, setSyncingArchiveId] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [saveFilename, setSaveFilename] = useState('arc-agi-2-submission.json');
  const [pendingMutation, setPendingMutation] = useState<PendingMutation>(null);
  const [mutating, setMutating] = useState(false);
  const [previewFile, setPreviewFile] = useState<RepoFileItem | null>(null);

  const currentFolder = breadcrumbs[breadcrumbs.length - 1];

  const loadFiles = useCallback(
    async (folderId: string, query: string) => {
      if (!getAccessToken()) return;
      setLoading(true);
      setErrorMessage(null);
      try {
        const items = await listDriveFiles({ folderId, searchQuery: query });
        setFiles(items);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to list Google Drive files.';
        setErrorMessage(msg);
        if (msg.toLowerCase().includes('sign in') || msg.includes('401')) {
          onAuthChange(null, true);
        }
      } finally {
        setLoading(false);
      }
    },
    [onAuthChange]
  );

  useEffect(() => {
    if (!needsAuth && getAccessToken()) {
      loadFiles(currentFolder.id, searchQuery);
    }
  }, [needsAuth, currentFolder.id, loadFiles, searchQuery]);

  const handleFollowDocsPath = async () => {
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const resolved = await resolveDriveFolderPath(DEFAULT_REPO_DRIVE_PATH);
      setSearchQuery('');
      setBreadcrumbs(resolved.crumbs);
      const items = await listDriveFiles({ folderId: resolved.targetFolderId });
      setFiles(items);
      const latestArchive = findLatestRepoArchive(items);
      setStatusMessage(
        latestArchive
          ? `Opened "${resolved.resolvedVia}" — detected archive "${latestArchive.name}". Click "Sync Docs Archive" or "Unpack to Repo".`
          : `Opened "${resolved.resolvedVia}" (${items.length} item${items.length === 1 ? '' : 's'}).`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Failed to follow My Drive\\arc_backup\\arc_extended_arga\\docs.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleFindRepoArchives = async () => {
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const [workMatches, dropMatches, codeNotesMatches, tgzMatches] = await Promise.all([
        findDriveFilesByName('repository_work'),
        findDriveFilesByName('drop_'),
        findDriveFilesByName('code_notes'),
        findDriveFilesByName('.tar.gz'),
      ]);
      const merged = new Map<string, DriveFileItem>();
      for (const item of [...workMatches, ...dropMatches, ...codeNotesMatches, ...tgzMatches]) {
        merged.set(item.id, item);
      }
      const list = Array.from(merged.values());
      setFiles(list);
      if (list.length === 0) {
        setErrorMessage(
          'No repository_work*.tar.gz or drop_*.tar.gz archives were found in this Google Drive account. If Drive for Desktop synced to another account, click "Upload .tar.gz to Drive" to upload your archive directly.'
        );
      } else {
        setStatusMessage(
          `Found ${list.length} .tar.gz archive(s) in Google Drive. Click "Unpack to Repo" on any archive to extract it into the Workbench.`
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to search Drive for .tar.gz archives.'
      );
    } finally {
      setLoading(false);
    }
  };

  const syncArchiveRequest = async (file: DriveFileItem, token: string): Promise<SyncedRepoPayload> => {
    const res = await fetch('/api/repo/sync-drive-archive', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ fileId: file.id, fileName: file.name }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || `Failed to unpack "${file.name}" (${res.status}).`);
    }
    return data as SyncedRepoPayload;
  };

  const handleSyncLatestDocsArchive = async () => {
    const token = getAccessToken();
    if (!token) {
      onAuthChange(null, true);
      return;
    }
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage('Traversing My Drive\\arc_backup\\arc_extended_arga\\docs...');
    try {
      const resolved = await resolveDriveFolderPath(DEFAULT_REPO_DRIVE_PATH);
      setSearchQuery('');
      setBreadcrumbs(resolved.crumbs);
      const items = await listDriveFiles({ folderId: resolved.targetFolderId });
      setFiles(items);

      const plan = findRepoArchiveSyncPlan(items);
      let baseTarget = plan.base;
      const overlays = [...plan.overlays];

      if (!baseTarget) {
        const globalMatches = await findDriveFilesByName('repository_work');
        baseTarget = findLatestRepoArchive(globalMatches);
      }
      if (!baseTarget && overlays.length === 0) {
        setStatusMessage(
          `Reached "${resolved.resolvedVia}" (${items.length} file(s)), but no .tar.gz archive was found inside. Click "Find .tar.gz" to search all of My Drive.`
        );
        return;
      }

      // If the primary target is an incremental overlay and base r7 runtime isn't present yet,
      // install repository_work*.tar.gz first and then overlay drop_store*/code_notes* on top.
      if (baseTarget && isOverlayRepoArchiveName(baseTarget.name) && !repoStatus?.hasNativeR7) {
        const workMatches = await findDriveFilesByName('repository_work');
        const fallbackBase = findLatestRepoArchive(workMatches);
        if (fallbackBase && fallbackBase.id !== baseTarget.id) {
          overlays.unshift(baseTarget);
          baseTarget = fallbackBase;
        }
      }

      const needsBase =
        Boolean(baseTarget) &&
        (!repoStatus?.hasNativeR7 ||
          (Boolean(repoStatus.baseSourceName) && baseTarget!.name !== repoStatus.baseSourceName) ||
          overlays.length === 0);
      if (baseTarget && needsBase) {
        const baseOk = await handleUnpackDriveArchive(baseTarget);
        if (!baseOk) return;
      }
      for (const overlay of overlays) {
        const overlayOk = await handleUnpackDriveArchive(overlay);
        if (!overlayOk) return;
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Failed to follow My Drive\\arc_backup\\arc_extended_arga\\docs and unpack archive.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleUnpackDriveArchive = async (file: DriveFileItem): Promise<boolean> => {
    const token = getAccessToken();
    if (!token) {
      onAuthChange(null, true);
      return false;
    }
    setSyncingArchiveId(file.id);
    setErrorMessage(null);
    setStatusMessage(`Downloading and unpacking "${file.name}" into Workbench workspace...`);
    try {
      const payload = await syncArchiveRequest(file, token);
      onRepoSynced(payload);
      if (payload.repoFiles.length > 0) {
        setPreviewFile(payload.repoFiles[0]);
      }
      if (payload.status.runtimeNotice) {
        setErrorMessage(payload.status.runtimeNotice);
      }
      setStatusMessage(
        `Unpacked "${file.name}": ${payload.status.totalFiles} workspace files indexed (${payload.repoFiles.length} code/note/LP files, ${payload.tasks.length} ARC task grids).`
      );
      return true;
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : `Unable to unpack "${file.name}".`);
      return false;
    } finally {
      setSyncingArchiveId(null);
    }
  };

  const handleUploadArchiveToDriveAndWorkspace = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMessage(null);
    setStatusMessage(`Uploading "${file.name}" to Google Drive (${currentFolder.name})...`);
    setUploadPct(0);

    try {
      const uploaded = await uploadDriveBinaryFile({
        file,
        parentFolderId: currentFolder.id,
        onProgress: (pct) => setUploadPct(pct),
      });

      if (isTarArchiveName(file.name)) {
        setStatusMessage(`Uploaded "${uploaded.name}" to Drive; unpacking into Workbench workspace...`);
        const payload = await uploadArchiveChunked(file, (pct) => setUploadPct(pct));

        onRepoSynced(payload);
        if (payload.repoFiles.length > 0) {
          setPreviewFile(payload.repoFiles[0]);
        }
        setStatusMessage(
          `Uploaded "${uploaded.name}" to Drive and unpacked ${payload.status.totalFiles} files (${payload.repoFiles.length} code/note/LP files, ${payload.tasks.length} ARC tasks).`
        );
      } else {
        setStatusMessage(`Uploaded "${uploaded.name}" to Google Drive.`);
      }
      await loadFiles(currentFolder.id, searchQuery);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : `Failed to upload "${file.name}".`);
    } finally {
      setUploadPct(null);
    }
  };

  const handleSignIn = async () => {
    setAuthLoading(true);
    setErrorMessage(null);
    try {
      const res = await googleSignIn();
      onAuthChange(res.user, false);
      setStatusMessage(`Connected to Google Drive as ${res.user.email ?? 'Google User'}.`);
      try {
        const resolved = await resolveDriveFolderPath(DEFAULT_REPO_DRIVE_PATH);
        setBreadcrumbs(resolved.crumbs);
        setStatusMessage(`Connected and followed "${resolved.resolvedVia}".`);
      } catch {
        await loadFiles(currentFolder.id, searchQuery);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Sign in failed. Please check popup permissions.'
      );
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    onAuthChange(null, true);
    setFiles([]);
    setPreviewFile(null);
    setStatusMessage(null);
  };

  const handlePreviewOrPinDriveFile = async (file: DriveFileItem, pinOnLoad = false) => {
    setErrorMessage(null);
    try {
      const rawText = await downloadDriveFileText(file.id);
      const ext = getExt(file.name);
      const formatted = ext === 'ipynb' ? formatIpynbAsReadableText(rawText) : rawText;
      const folderPrefix = breadcrumbs.map((b) => b.name).join('/');
      const existing = repoFiles.find((r) => r.id === `drive:${file.id}`);
      const item: RepoFileItem = {
        id: `drive:${file.id}`,
        name: file.name,
        path: `${folderPrefix}/${file.name}`,
        extension: ext,
        source: 'drive',
        content: formatted,
        pinnedForSolver: pinOnLoad ? true : existing?.pinnedForSolver ?? false,
        sizeBytes: file.size ? Number(file.size) : formatted.length,
        mimeType: file.mimeType,
        driveFileId: file.id,
      };
      onUpsertRepoFiles([item]);
      setPreviewFile(item);
      if (pinOnLoad) {
        setStatusMessage(`Pinned "${file.name}" as ARGA solver context.`);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : `Unable to read "${file.name}".`);
    }
  };

  const handleImportFile = async (file: DriveFileItem) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const content = await downloadDriveFileText(file.id);
      const parsed = parseArcTaskJson(content, file.name, 'drive', {
        driveFileId: file.id,
        driveFileName: file.name,
      });
      onImportTasks(parsed, true);
      setStatusMessage(`Imported ${parsed.length} task(s) from "${file.name}".`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Failed to parse "${file.name}" as ARC-AGI-2 JSON.`
      );
    }
  };

  const handleRecursiveIndexAndLoad = async () => {
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const scanned = await scanDriveFolderRecursive(currentFolder.id, currentFolder.name, 100);
      const jsonEntries = scanned.filter((s) => s.file.name.toLowerCase().endsWith('.json'));
      const codeEntries = scanned.filter((s) => {
        const ext = getExt(s.file.name);
        return ext !== 'json' && TEXT_EXTENSIONS.has(ext);
      });

      const importedTasks: ArcTask[] = [];
      for (const entry of jsonEntries.slice(0, 40)) {
        try {
          const text = await downloadDriveFileText(entry.file.id);
          const tasks = parseArcTaskJson(text, entry.file.name, 'drive', {
            driveFileId: entry.file.id,
            driveFileName: entry.file.name,
          });
          importedTasks.push(...tasks);
        } catch {
          // Non-ARC JSON files are skipped cleanly
        }
      }

      const indexedRepoFiles: RepoFileItem[] = [];
      for (const entry of codeEntries.slice(0, 25)) {
        try {
          const raw = await downloadDriveFileText(entry.file.id);
          const ext = getExt(entry.file.name);
          const content = ext === 'ipynb' ? formatIpynbAsReadableText(raw) : raw;
          indexedRepoFiles.push({
            id: `drive:${entry.file.id}`,
            name: entry.file.name,
            path: entry.path,
            extension: ext,
            source: 'drive',
            content,
            pinnedForSolver:
              /readme|arga|abstraction|dsl|filter|transform|store|lexicon|ontology/i.test(
                entry.file.name
              ) || ext === 'lp',
            sizeBytes: entry.file.size ? Number(entry.file.size) : content.length,
            mimeType: entry.file.mimeType,
            driveFileId: entry.file.id,
          });
        } catch {
          // Skip unreadable files
        }
      }

      if (indexedRepoFiles.length > 0) {
        onUpsertRepoFiles(indexedRepoFiles);
        setPreviewFile(indexedRepoFiles[0]);
      }
      if (importedTasks.length > 0) {
        onImportTasks(importedTasks, false);
      }

      setStatusMessage(
        `Indexed "${currentFolder.name}": loaded ${importedTasks.length} ARC task(s) and ${indexedRepoFiles.length} repo file(s).`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to scan Drive repository.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveNewSubmission = async () => {
    const cleanName = saveFilename.trim() || 'arc-agi-2-submission.json';
    const existing = files.find(
      (f) =>
        f.name.toLowerCase() === cleanName.toLowerCase() &&
        f.mimeType !== 'application/vnd.google-apps.folder'
    );
    if (existing) {
      setPendingMutation({ kind: 'overwrite', file: existing });
      return;
    }

    setMutating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const created = await createDriveJsonFile({
        name: cleanName,
        content: submissionJson,
        parentFolderId: currentFolder.id,
      });
      setStatusMessage(`Saved "${created.name}" to Google Drive.`);
      await loadFiles(currentFolder.id, searchQuery);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save submission to Drive.');
    } finally {
      setMutating(false);
    }
  };

  const handleConfirmMutation = async () => {
    if (!pendingMutation) return;
    setMutating(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      if (pendingMutation.kind === 'overwrite') {
        await updateDriveJsonFile({
          fileId: pendingMutation.file.id,
          content: submissionJson,
        });
        setStatusMessage(`Updated "${pendingMutation.file.name}" in Google Drive.`);
      } else if (pendingMutation.kind === 'delete') {
        await deleteDriveFile(pendingMutation.file.id);
        setStatusMessage(`Deleted "${pendingMutation.file.name}" from Google Drive.`);
      }
      setPendingMutation(null);
      await loadFiles(currentFolder.id, searchQuery);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Google Drive action failed.');
      setPendingMutation(null);
    } finally {
      setMutating(false);
    }
  };

  if (needsAuth || !getAccessToken()) {
    return (
      <section className="mx-auto flex max-w-2xl flex-col items-start rounded-lg border border-slate-200 bg-white p-8">
        <h2 className="text-lg font-semibold text-slate-900">
          Follow <span className="font-mono">arc_backup\arc_extended_arga\docs</span> &amp; Drive Library
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Sign in with your Google account to follow{' '}
          <span className="font-mono font-medium text-slate-900">
            My Drive\arc_backup\arc_extended_arga\docs
          </span>
          , locate or upload{' '}
          <span className="font-mono font-medium text-slate-900">repository_work*.tar.gz</span>{' '}
          archives (containing <span className="font-mono">r7</span> code, Clingo{' '}
          <span className="font-mono">.lp</span> store files, notes, and task grids), unpack them into
          the native Workbench, and save verified pass@2 submissions back to Drive.
        </p>

        {repoStatus?.synced && (
          <div className="mt-4 w-full rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
            Synced workspace archive: <span className="font-mono font-semibold">{repoStatus.sourceName}</span>{' '}
            ({repoStatus.totalFiles} files across {repoStatus.topDirs.join(', ') || 'root'}).
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 w-full rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
          >
            {errorMessage}
          </div>
        )}

        <div className="mt-6">
          <GoogleSignInButton onClick={handleSignIn} disabled={authLoading} />
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Google Drive Repository Explorer
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Signed in as{' '}
            <span className="font-medium text-slate-800">{user?.email ?? 'Google Account'}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleFollowDocsPath}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-blue-600 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            Follow arc_backup/arc_extended_arga/docs
          </button>

          <button
            type="button"
            onClick={handleSyncLatestDocsArchive}
            disabled={loading || syncingArchiveId !== null}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            {syncingArchiveId ? 'Unpacking Archive...' : 'Sync Docs Archive'}
          </button>

          <button
            type="button"
            onClick={handleFindRepoArchives}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            Find .tar.gz
          </button>

          <label
            htmlFor="drive-archive-upload"
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 ${
              uploadPct !== null ? 'opacity-60 pointer-events-none' : ''
            }`}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            {uploadPct !== null ? `Uploading (${uploadPct}%)` : 'Upload .tar.gz to Drive'}
            <input
              id="drive-archive-upload"
              type="file"
              accept=".tar.gz,.tgz,.json,.lp,.py,.md,.txt"
              disabled={uploadPct !== null}
              onChange={handleUploadArchiveToDriveAndWorkspace}
              className="sr-only"
            />
          </label>

          <div className="flex items-center gap-2">
            <label htmlFor="drive-save-filename" className="sr-only">
              Submission filename for Google Drive
            </label>
            <input
              id="drive-save-filename"
              type="text"
              value={saveFilename}
              onChange={(e) => setSaveFilename(e.target.value)}
              className="w-44 rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              onClick={handleSaveNewSubmission}
              disabled={mutating}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
              Save Submission
            </button>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </div>

      {repoStatus?.synced && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700">
          <div>
            Synced workspace:{' '}
            <span className="font-mono font-semibold text-slate-900">{repoStatus.sourceName}</span>{' '}
            · <span className="font-mono tabular-nums">{repoStatus.totalFiles}</span> files · dirs:{' '}
            <span className="font-mono text-slate-900">
              {repoStatus.topDirs.slice(0, 8).join(', ') || 'root'}
            </span>
          </div>
          <div className="font-mono text-[11px] text-slate-500">
            .lp: {repoStatus.countsByExt.lp ?? 0} · .py: {repoStatus.countsByExt.py ?? 0} · .md:{' '}
            {repoStatus.countsByExt.md ?? 0} · .json: {repoStatus.countsByExt.json ?? 0}
          </div>
        </div>
      )}

      {statusMessage && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800"
        >
          {errorMessage}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="rounded-lg border border-slate-200 bg-white lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <nav aria-label="Google Drive folder path" className="flex flex-wrap items-center gap-1 text-xs">
              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.id}>
                  {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />}
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setBreadcrumbs(breadcrumbs.slice(0, idx + 1));
                    }}
                    className={`rounded px-1.5 py-1 font-medium hover:bg-slate-100 whitespace-nowrap shrink-0 ${
                      idx === breadcrumbs.length - 1 ? 'text-slate-900 font-semibold' : 'text-slate-600'
                    }`}
                  >
                    {crumb.name}
                  </button>
                </React.Fragment>
              ))}
            </nav>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <label htmlFor="drive-search-input" className="sr-only">
                  Search Google Drive files
                </label>
                <Search
                  className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="drive-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search repo files..."
                  className="w-40 rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handleRecursiveIndexAndLoad}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Index Repo & Puzzles
              </button>
              <button
                type="button"
                onClick={() => loadFiles(currentFolder.id, searchQuery)}
                disabled={loading}
                aria-label="Refresh Google Drive files"
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Name</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Size</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && files.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-10 text-center text-slate-500">
                      Loading Google Drive contents...
                    </td>
                  </tr>
                ) : files.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-4 py-10 text-center text-slate-500">
                      No files found in this folder.
                    </td>
                  </tr>
                ) : (
                  files.map((file) => {
                    const isFolder = file.mimeType === 'application/vnd.google-apps.folder';
                    const ext = getExt(file.name);
                    const isJson = ext === 'json' || file.mimeType === 'application/json';
                    const isArchive = isTarArchiveName(file.name);
                    const isText = TEXT_EXTENSIONS.has(ext);
                    const isPinned = repoFiles.some(
                      (r) => r.id === `drive:${file.id}` && r.pinnedForSolver
                    );
                    const sizeKb = file.size
                      ? Number(file.size) >= 1024 * 1024
                        ? `${(Number(file.size) / (1024 * 1024)).toFixed(1)} MB`
                        : `${Math.max(1, Math.round(Number(file.size) / 1024))} KB`
                      : '—';

                    return (
                      <tr key={file.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5">
                          {isFolder ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSearchQuery('');
                                setBreadcrumbs([...breadcrumbs, { id: file.id, name: file.name }]);
                              }}
                              className="inline-flex items-center gap-2 font-medium text-blue-700 hover:underline"
                            >
                              <Folder className="h-4 w-4 text-blue-600" aria-hidden="true" />
                              <span>{file.name}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => isText && handlePreviewOrPinDriveFile(file, false)}
                              className="inline-flex items-center gap-2 text-left font-mono text-slate-800 hover:text-blue-700"
                            >
                              {isArchive ? (
                                <Archive className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                              ) : isJson ? (
                                <FileJson className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                              ) : (
                                <FileCode2 className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                              )}
                              <span className="truncate max-w-[210px]">{file.name}</span>
                            </button>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500">
                          {sizeKb}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {!isFolder && (
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {isArchive && (
                                <button
                                  type="button"
                                  disabled={syncingArchiveId !== null}
                                  onClick={() => handleUnpackDriveArchive(file)}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-600 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap shrink-0"
                                >
                                  <Archive className="h-3 w-3" aria-hidden="true" />
                                  {syncingArchiveId === file.id ? 'Unpacking...' : 'Unpack to Repo'}
                                </button>
                              )}
                              {isJson && (
                                <button
                                  type="button"
                                  onClick={() => handleImportFile(file)}
                                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                                >
                                  <Download className="h-3 w-3" aria-hidden="true" />
                                  Load Task
                                </button>
                              )}
                              {isText && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const existing = repoFiles.find((r) => r.id === `drive:${file.id}`);
                                    if (existing) {
                                      onTogglePinRepoFile(existing.id);
                                    } else {
                                      handlePreviewOrPinDriveFile(file, true);
                                    }
                                  }}
                                  className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 ${
                                    isPinned
                                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  <Pin className="h-3 w-3" aria-hidden="true" />
                                  {isPinned ? 'Pinned' : 'Pin'}
                                </button>
                              )}
                              {isJson && (
                                <button
                                  type="button"
                                  onClick={() => setPendingMutation({ kind: 'overwrite', file })}
                                  className="inline-flex items-center rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                                >
                                  Update
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setPendingMutation({ kind: 'delete', file })}
                                aria-label={`Delete ${file.name} from Google Drive`}
                                className="inline-flex items-center rounded border border-red-200 bg-white p-1 text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-col rounded-lg border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <div className="flex items-center gap-2 min-w-0">
              <Code2 className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
              <span className="truncate font-mono text-xs font-semibold text-slate-900">
                {previewFile ? previewFile.path : 'Repo File Preview'}
              </span>
            </div>
            {previewFile && (
              <button
                type="button"
                onClick={() => onTogglePinRepoFile(previewFile.id)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                  repoFiles.find((r) => r.id === previewFile.id)?.pinnedForSolver
                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Pin className="h-3 w-3" aria-hidden="true" />
                {repoFiles.find((r) => r.id === previewFile.id)?.pinnedForSolver
                  ? 'Pinned in Solver'
                  : 'Use in Solver'}
              </button>
            )}
          </div>

          {previewFile?.content ? (
            <pre className="flex-1 max-h-[520px] overflow-auto bg-slate-900 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
              {previewFile.content}
            </pre>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <p className="text-xs font-medium text-slate-700">No file selected</p>
              <p className="mt-1 text-xs text-slate-500">
                Click any .py, .ipynb, .md, or .json file in Google Drive—or click Index Repo &
                Puzzles—to inspect its contents and pin it for Gemini program synthesis.
              </p>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={pendingMutation !== null}
        title={
          pendingMutation?.kind === 'delete'
            ? 'Delete Google Drive File?'
            : 'Overwrite Google Drive File?'
        }
        description={
          pendingMutation?.kind === 'delete'
            ? `Are you sure you want to permanently delete "${pendingMutation.file.name}" from Google Drive? This action cannot be undone.`
            : pendingMutation
            ? `Are you sure you want to overwrite "${pendingMutation.file.name}" in Google Drive with your current ARC-AGI-2 submission JSON?`
            : ''
        }
        confirmLabel={pendingMutation?.kind === 'delete' ? 'Delete File' : 'Overwrite File'}
        destructive={pendingMutation?.kind === 'delete'}
        busy={mutating}
        onConfirm={handleConfirmMutation}
        onCancel={() => setPendingMutation(null)}
      />
    </section>
  );
};
