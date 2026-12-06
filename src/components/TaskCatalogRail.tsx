import React, { useMemo, useState } from 'react';
import { FolderOpen, Search, Upload } from 'lucide-react';
import { computeTaskStatus } from '../arc/engine';
import {
  ArcTask,
  NativeTaskCatalogEntry,
  TaskAttemptState,
  TaskSource,
  TaskStatus,
} from '../arc/types';

interface TaskCatalogRailProps {
  tasks: ArcTask[];
  selectedTaskId: string;
  attemptsByTaskId: Record<string, TaskAttemptState>;
  nativeCatalog?: Record<string, NativeTaskCatalogEntry>;
  loadingTaskId?: string | null;
  taskLoadError?: string | null;
  onLoadArc2TaskById: (taskId: string) => Promise<void>;
  onSelectTask: (taskId: string) => void;
  onOpenImport: () => void;
  onOpenDrive: () => void;
}

const STATUS_LABELS: Record<TaskStatus, { text: string; className: string }> = {
  exact_match: { text: 'Exact Match', className: 'text-emerald-700 font-semibold' },
  train_verified: { text: 'Train Pass', className: 'text-blue-700 font-semibold' },
  draft: { text: 'Draft', className: 'text-amber-700 font-medium' },
  unsolved: { text: 'Unsolved', className: 'text-slate-500' },
};

const SOURCE_LABELS: Record<TaskSource, string> = {
  builtin: 'Sample',
  arc2_eval: 'ARC-2 Eval',
  arc2_train: 'ARC-2 Train',
  local: 'r7 / Local',
  drive: 'Drive',
};

type SourceFilter = 'all' | 'arc2' | 'builtin' | 'local' | 'drive';

export const TaskCatalogRail: React.FC<TaskCatalogRailProps> = ({
  tasks,
  selectedTaskId,
  attemptsByTaskId,
  nativeCatalog,
  loadingTaskId,
  taskLoadError,
  onLoadArc2TaskById,
  onSelectTask,
  onOpenImport,
  onOpenDrive,
}) => {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const trimmedHexQuery = query.trim().toLowerCase();
  const isHexArcId = /^[a-f0-9]{6,16}$/.test(trimmedHexQuery);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((t) => {
      if (sourceFilter === 'arc2') {
        if (t.source !== 'arc2_eval' && t.source !== 'arc2_train') return false;
      } else if (sourceFilter !== 'all' && t.source !== sourceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        t.id.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        (t.category ?? '').toLowerCase().includes(q)
      );
    });
  }, [tasks, query, sourceFilter]);

  return (
    <aside
      aria-label="Puzzle task catalog"
      className="flex w-full flex-col border-b border-slate-200 bg-white lg:w-72 lg:shrink-0 lg:border-r lg:border-b-0"
    >
      <div className="border-b border-slate-200 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Task Catalog</h2>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {filteredTasks.length}/{tasks.length}
          </span>
        </div>

        <div className="relative mt-3">
          <label htmlFor="task-search-input" className="sr-only">
            Filter tasks by ID or title
          </label>
          <Search
            className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-slate-400"
            aria-hidden="true"
          />
          <input
            id="task-search-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isHexArcId && filteredTasks.length === 0 && !loadingTaskId) {
                void onLoadArc2TaskById(trimmedHexQuery);
              }
            }}
            placeholder="Filter by ID (e.g. 142ca369)..."
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
          />
        </div>

        <div
          className="mt-2.5 grid grid-cols-5 gap-1 rounded-md bg-slate-100 p-1"
          role="group"
          aria-label="Filter tasks by source"
        >
          {(['all', 'arc2', 'builtin', 'local', 'drive'] as const).map((src) => (
            <button
              key={src}
              type="button"
              onClick={() => setSourceFilter(src)}
              className={`rounded px-1 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                sourceFilter === src
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {src === 'all'
                ? 'All'
                : src === 'arc2'
                ? 'ARC-2'
                : src === 'builtin'
                ? 'Built-in'
                : src === 'local'
                ? 'r7'
                : 'Drive'}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 max-h-64 lg:max-h-none">
        {filteredTasks.length === 0 ? (
          <div className="p-6 text-center space-y-2.5">
            <p className="text-xs font-medium text-slate-700">No matching tasks</p>
            {isHexArcId ? (
              <>
                <button
                  type="button"
                  onClick={() => void onLoadArc2TaskById(trimmedHexQuery)}
                  disabled={Boolean(loadingTaskId)}
                  className="inline-flex items-center justify-center rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  {loadingTaskId === trimmedHexQuery
                    ? `Loading ${trimmedHexQuery}...`
                    : `Load ARC-2 Task ${trimmedHexQuery}`}
                </button>
                {taskLoadError && (
                  <p className="text-[11px] text-red-700">{taskLoadError}</p>
                )}
              </>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                Enter an ARC-AGI-2 task ID or sync repository_work*.tar.gz from Drive.
              </p>
            )}
          </div>
        ) : (
          filteredTasks.map((task) => {
            const isSelected = task.id === selectedTaskId;
            const status = computeTaskStatus(task, attemptsByTaskId[task.id]);
            const statusInfo = STATUS_LABELS[status];
            const cat = nativeCatalog?.[task.id];
            const lpTag = cat?.hasFusedLp ? '.lp' : cat?.hasRoom ? 'room' : cat?.hasScene ? 'scene' : null;
            return (
              <button
                key={task.id}
                type="button"
                onClick={() => onSelectTask(task.id)}
                className={`flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-blue-600 ${
                  isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`truncate text-xs font-semibold ${
                      isSelected ? 'text-blue-900' : 'text-slate-900'
                    }`}
                  >
                    {task.title}
                  </span>
                  <span className={`text-[11px] whitespace-nowrap shrink-0 ${statusInfo.className}`}>
                    {statusInfo.text}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-slate-500">
                  <span className="truncate">{task.id}</span>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">{SOURCE_LABELS[task.source]}</span>
                  {lpTag && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0 font-semibold text-emerald-700">{lpTag}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">
                    {task.train.length}T/{task.test.length}E
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50 p-3">
        <button
          type="button"
          onClick={onOpenImport}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          Import JSON
        </button>
        <button
          type="button"
          onClick={onOpenDrive}
          className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
          Browse Drive
        </button>
      </div>
    </aside>
  );
};
