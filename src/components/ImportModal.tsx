import React, { useState } from 'react';
import { Archive, Download, FolderOpen, GitBranch, Upload, X } from 'lucide-react';
import { formatIpynbAsReadableText } from '../arc/arga';
import { parseArcTaskJson } from '../arc/engine';
import { ArcTask, NativeTaskCatalogEntry, RepoFileItem } from '../arc/types';
import { uploadArchiveChunked } from '../services/repoUpload';

export interface SyncedRepoPayload {
  status: {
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
  };
  hasNativeR7?: boolean;
  repoFiles: RepoFileItem[];
  tasks: ArcTask[];
  nativeCatalog?: Record<string, NativeTaskCatalogEntry>;
  abstractions?: Array<{ id: string; description: string }>;
}

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  onImport: (tasks: ArcTask[], repoFiles?: RepoFileItem[]) => void;
  onRepoSynced?: (payload: SyncedRepoPayload) => void;
}

const REPO_TEXT_EXTS = new Set([
  'py',
  'lp',
  'asp',
  'clingo',
  'ipynb',
  'md',
  'txt',
  'yaml',
  'yml',
  'toml',
  'ts',
  'js',
]);

function getExt(name: string): string {
  const parts = name.toLowerCase().split('.');
  return parts.length > 1 ? parts.pop()! : '';
}

export const ImportModal: React.FC<ImportModalProps> = ({
  open,
  onClose,
  onImport,
  onRepoSynced,
}) => {
  const [taskId, setTaskId] = useState('custom_arc_task');
  const [rawJson, setRawJson] = useState('');
  const [githubUrl, setGithubUrl] = useState('');
  const [githubRef, setGithubRef] = useState('');
  const [syncingGithub, setSyncingGithub] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [archiveUploadPct, setArchiveUploadPct] = useState<number | null>(null);

  if (!open) return null;

  const handleArchiveUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setArchiveUploadPct(0);

    try {
      const payload = await uploadArchiveChunked(file, (pct) => setArchiveUploadPct(pct));
      if (onRepoSynced) {
        onRepoSynced(payload);
      } else {
        onImport(payload.tasks, payload.repoFiles);
      }
      setRawJson('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extract .tar.gz archive.');
    } finally {
      setArchiveUploadPct(null);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setError(null);
    const collectedTasks: ArcTask[] = [];
    const collectedRepoFiles: RepoFileItem[] = [];

    try {
      for (const file of Array.from(files)) {
        const relPath =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        if (
          relPath.includes('/.git/') ||
          relPath.includes('/__pycache__/') ||
          relPath.includes('/node_modules/')
        ) {
          continue;
        }

        const ext = getExt(file.name);
        if (ext === 'json') {
          const text = await file.text();
          try {
            const tasks = parseArcTaskJson(text, file.name, 'local');
            collectedTasks.push(...tasks);
          } catch {
            // Non-ARC JSON inside a repo folder still gets indexed if small
            if (text.length < 100000) {
              collectedRepoFiles.push({
                id: `local:${relPath}`,
                name: file.name,
                path: relPath,
                extension: ext,
                source: 'local',
                content: text,
                pinnedForSolver: false,
                sizeBytes: file.size,
              });
            }
          }
        } else if (REPO_TEXT_EXTS.has(ext) && file.size < 250000) {
          const raw = await file.text();
          const content = ext === 'ipynb' ? formatIpynbAsReadableText(raw) : raw;
          collectedRepoFiles.push({
            id: `local:${relPath}`,
            name: file.name,
            path: relPath,
            extension: ext,
            source: 'local',
            content,
            pinnedForSolver: /readme|arga|abstraction|dsl|filter|transform|store|lexicon|ontology/i.test(
              file.name
            ) || ext === 'lp',
            sizeBytes: file.size,
          });
        }
      }

      if (collectedTasks.length === 0 && collectedRepoFiles.length === 0) {
        setError('No valid ARC-AGI-2 JSON tasks or readable repository files found.');
        return;
      }

      onImport(collectedTasks, collectedRepoFiles);
      setRawJson('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read selected files.');
    }
  };

  const handlePasteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!rawJson.trim()) {
      setError('Please paste valid ARC-AGI-2 JSON or select files/folders above.');
      return;
    }
    try {
      const parsed = parseArcTaskJson(rawJson, taskId.trim() || 'custom_arc_task', 'local');
      onImport(parsed);
      setRawJson('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid ARC-AGI-2 JSON payload.');
    }
  };

  const handleGitHubSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedUrl = githubUrl.trim();
    if (!trimmedUrl) {
      setError('Please enter a GitHub repository URL, commit URL, or owner/repo.');
      return;
    }

    setSyncingGithub(true);
    try {
      const res = await fetch('/api/repo/sync-github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: trimmedUrl,
          ref: githubRef.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Failed to sync from GitHub (${res.status}).`);
      }
      const payload = data as SyncedRepoPayload;
      if (onRepoSynced) {
        onRepoSynced(payload);
      } else {
        onImport(payload.tasks, payload.repoFiles);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to sync repository from GitHub.');
    } finally {
      setSyncingGithub(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <h2 id="import-modal-title" className="text-base font-semibold text-slate-900">
            Import ARC-AGI-2 Tasks &amp; Repo Archive
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import dialog"
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label
            htmlFor="arc-file-upload"
            className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-center hover:border-blue-500 hover:bg-blue-50/40"
          >
            <Upload className="h-5 w-5 text-slate-500" aria-hidden="true" />
            <span className="mt-1.5 text-xs font-semibold text-slate-800">
              Select .json Tasks
            </span>
            <span className="mt-0.5 text-[11px] text-slate-500">
              Single or challenge bundles
            </span>
            <input
              id="arc-file-upload"
              type="file"
              accept=".json,application/json"
              multiple
              onChange={handleFileUpload}
              className="sr-only"
            />
          </label>

          <label
            htmlFor="arc-folder-upload"
            className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-blue-300 bg-blue-50/30 px-3 py-4 text-center hover:border-blue-600 hover:bg-blue-50/70"
          >
            <FolderOpen className="h-5 w-5 text-blue-600" aria-hidden="true" />
            <span className="mt-1.5 text-xs font-semibold text-slate-900">
              Open Repo Folder
            </span>
            <span className="mt-0.5 text-[11px] text-slate-500">
              Index .lp, .py, .md, .json
            </span>
            <input
              id="arc-folder-upload"
              type="file"
              webkitdirectory=""
              multiple
              onChange={handleFileUpload}
              className="sr-only"
            />
          </label>

          <label
            htmlFor="arc-archive-upload"
            className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-emerald-400 bg-emerald-50/40 px-3 py-4 text-center hover:border-emerald-600 hover:bg-emerald-50"
          >
            <Archive className="h-5 w-5 text-emerald-700" aria-hidden="true" />
            <span className="mt-1.5 text-xs font-semibold text-slate-900">
              {archiveUploadPct !== null
                ? `Unpacking (${archiveUploadPct}%)`
                : 'Upload .tar.gz Archive'}
            </span>
            <span className="mt-0.5 text-[11px] text-slate-500">
              Unpack repository_work*.tar.gz
            </span>
            <input
              id="arc-archive-upload"
              type="file"
              accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
              disabled={archiveUploadPct !== null}
              onChange={handleArchiveUpload}
              className="sr-only"
            />
          </label>
        </div>

        <form
          onSubmit={handleGitHubSync}
          className="mt-4 rounded-md border border-slate-200 bg-slate-50/70 p-3.5"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
            <GitBranch className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
            Sync from GitHub (clean tarball, no .git)
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-12">
            <div className="sm:col-span-7">
              <label htmlFor="github-repo-url" className="sr-only">
                GitHub repository or commit URL
              </label>
              <input
                id="github-repo-url"
                type="text"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="https://github.com/owner/repo/commit/..."
                disabled={syncingGithub}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="github-ref-input" className="sr-only">
                Branch or commit SHA (optional)
              </label>
              <input
                id="github-ref-input"
                type="text"
                value={githubRef}
                onChange={(e) => setGithubRef(e.target.value)}
                placeholder="Branch / SHA (opt.)"
                disabled={syncingGithub}
                className="w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={syncingGithub}
                className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {syncingGithub ? 'Syncing...' : 'Sync Repo'}
              </button>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            Accepts <span className="font-mono">github.com/owner/repo</span>,{' '}
            <span className="font-mono">.../commit/&lt;sha&gt;</span>, or{' '}
            <span className="font-mono">owner/repo</span>. For private repos, set{' '}
            <span className="font-mono">GITHUB_TOKEN</span> in Settings &rarr; Secrets.
          </p>
        </form>

        <form onSubmit={handlePasteSubmit} className="mt-4 space-y-3">
          <div>
            <label htmlFor="paste-task-id" className="block text-xs font-medium text-slate-700">
              Task ID (for single-task JSON)
            </label>
            <input
              id="paste-task-id"
              type="text"
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="paste-json-area" className="block text-xs font-medium text-slate-700">
              Or paste raw ARC JSON
            </label>
            <textarea
              id="paste-json-area"
              rows={6}
              value={rawJson}
              onChange={(e) => setRawJson(e.target.value)}
              placeholder='{"train":[{"input":[[0,1]],"output":[[1,0]]}],"test":[{"input":[[2,3]]}]}'
              className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <a
              href="/api/export-source"
              download="arc-agi-2-workbench-source.zip"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
              Download App Source (.zip)
            </a>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Import JSON
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
