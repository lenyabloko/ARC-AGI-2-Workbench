import React, { useEffect, useMemo, useState } from 'react';
import { CheckCheck, Database, Download, Play, Search, Square } from 'lucide-react';
import { computeTaskStatus } from '../arc/engine';
import {
  ArcTask,
  NativeRunReport,
  NativeTaskCatalogEntry,
  TaskAttemptState,
  TaskSource,
  VerificationReport,
} from '../arc/types';

export interface BatchProgressState {
  running: boolean;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  runningIds: string[];
  errorsByTaskId: Record<string, string>;
  fatalError: string | null;
  cooldownUntil?: number | null;
  cooldownReason?: string | null;
}

interface BatchRunnerViewProps {
  tasks: ArcTask[];
  attemptsByTaskId: Record<string, TaskAttemptState>;
  nativeCatalog: Record<string, NativeTaskCatalogEntry>;
  hasNativeR7: boolean;
  pinnedRepoCount: number;
  batchState: BatchProgressState;
  loadingSplit: 'evaluation' | 'training' | null;
  datasetNotice: string | null;
  datasetError: string | null;
  onLoadArc2Split: (split: 'evaluation' | 'training', limit?: number) => Promise<ArcTask[]>;
  onStartBatchSolve: (options: {
    taskIds: string[];
    maxRounds: number;
    concurrency: number;
    connectivity: 4 | 8;
    thinkingLevel: 'MEDIUM' | 'HIGH';
  }) => void;
  onStopBatchSolve: () => void;
  onUpdateTaskVerification: (
    taskId: string,
    code: string,
    hypothesis: string,
    report: VerificationReport,
    applyPredictions?: boolean,
    nativeRun?: NativeRunReport
  ) => void;
  onOpenTask: (taskId: string) => void;
  onOpenSubmission: () => void;
}

type StatusFilter = 'all' | 'unsolved' | 'train_verified' | 'exact_match' | 'error';

const SOURCE_LABELS: Record<TaskSource, string> = {
  builtin: 'Benchmark',
  arc2_eval: 'ARC-2 Eval',
  arc2_train: 'ARC-2 Train',
  local: 'r7 / Local',
  drive: 'Drive',
};

export const BatchRunnerView: React.FC<BatchRunnerViewProps> = ({
  tasks,
  attemptsByTaskId,
  nativeCatalog,
  hasNativeR7,
  pinnedRepoCount,
  batchState,
  loadingSplit,
  datasetNotice,
  datasetError,
  onLoadArc2Split,
  onStartBatchSolve,
  onStopBatchSolve,
  onUpdateTaskVerification,
  onOpenTask,
  onOpenSubmission,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(() => tasks.map((t) => t.id));
  const [maxRounds, setMaxRounds] = useState(2);
  const [concurrency, setConcurrency] = useState(1);
  const [connectivity, setConnectivity] = useState<4 | 8>(4);
  const [thinkingLevel, setThinkingLevel] = useState<'MEDIUM' | 'HIGH'>('MEDIUM');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [verifyingNative, setVerifyingNative] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!batchState.running || !batchState.cooldownUntil || batchState.cooldownUntil <= Date.now()) {
      return;
    }
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => window.clearInterval(timer);
  }, [batchState.running, batchState.cooldownUntil]);

  useEffect(() => {
    setSelectedIds((prev) => {
      const prevSet = new Set(prev);
      const validIds = tasks.map((t) => t.id);
      const merged = validIds.filter((id) => prevSet.has(id));
      const newIds = validIds.filter((id) => !prevSet.has(id));
      if (newIds.length === 0 && merged.length === prev.length) return prev;
      return [...merged, ...newIds];
    });
  }, [tasks]);

  const stats = useMemo(() => {
    let exact = 0;
    let trainPass = 0;
    let draft = 0;
    let unsolved = 0;
    for (const task of tasks) {
      const s = computeTaskStatus(task, attemptsByTaskId[task.id]);
      if (s === 'exact_match') {
        exact++;
        trainPass++;
      } else if (s === 'train_verified') {
        trainPass++;
      } else if (s === 'draft') {
        draft++;
      } else {
        unsolved++;
      }
    }
    return { total: tasks.length, exact, trainPass, draft, unsolved };
  }, [tasks, attemptsByTaskId]);

  const unsolvedIds = useMemo(
    () =>
      tasks
        .filter((t) => {
          const s = computeTaskStatus(t, attemptsByTaskId[t.id]);
          return s !== 'exact_match' && s !== 'train_verified';
        })
        .map((t) => t.id),
    [tasks, attemptsByTaskId]
  );

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((task) => {
      const status = computeTaskStatus(task, attemptsByTaskId[task.id]);
      const hasError = Boolean(batchState.errorsByTaskId[task.id]);

      if (statusFilter === 'unsolved' && (status === 'exact_match' || status === 'train_verified')) {
        return false;
      }
      if (statusFilter === 'train_verified' && status !== 'train_verified' && status !== 'exact_match') {
        return false;
      }
      if (statusFilter === 'exact_match' && status !== 'exact_match') {
        return false;
      }
      if (statusFilter === 'error' && !hasError) {
        return false;
      }
      if (!q) return true;
      return (
        task.id.toLowerCase().includes(q) ||
        task.title.toLowerCase().includes(q) ||
        (task.category ?? '').toLowerCase().includes(q)
      );
    });
  }, [tasks, attemptsByTaskId, batchState.errorsByTaskId, statusFilter, query]);

  const toggleTask = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleLoadAndSelect = async (split: 'evaluation' | 'training', limit?: number) => {
    const loaded = await onLoadArc2Split(split, limit);
    if (loaded.length > 0) {
      setSelectedIds((prev) => {
        const set = new Set(prev);
        for (const t of loaded) set.add(t.id);
        return Array.from(set);
      });
    }
  };

  const handleVerifyQueuedNative = async () => {
    if (!hasNativeR7 || verifyingNative) return;
    setVerifyingNative(true);
    try {
      for (const id of selectedIds) {
        const task = tasks.find((t) => t.id === id);
        if (!task) continue;
        const state = attemptsByTaskId[id];
        const cat = nativeCatalog[id];
        const variantObj = cat?.variants[0];
        const lpCode = state?.activeCode || variantObj?.programCode;
        if (!lpCode) continue;

        const res = await fetch('/api/native/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            task,
            lpCode,
            lexiconCode: variantObj?.lexiconCode,
            variant: state?.activeVariant ?? variantObj?.variant ?? 'fused',
            abstraction: variantObj?.abstraction ?? cat?.abstraction ?? 'auto',
          }),
        });
        if (!res.ok) continue;
        const run = (await res.json()) as NativeRunReport;
        onUpdateTaskVerification(
          id,
          lpCode,
          `Native r7 (${run.abstraction}) · ${run.status}`,
          run.report,
          true,
          run
        );
      }
    } finally {
      setVerifyingNative(false);
    }
  };

  const handleSolveAllUnsolved = () => {
    const targets = unsolvedIds.length > 0 ? unsolvedIds : tasks.map((t) => t.id);
    onStartBatchSolve({
      taskIds: targets,
      maxRounds,
      concurrency,
      connectivity,
      thinkingLevel,
    });
  };

  const handleSolveSelected = () => {
    if (selectedIds.length === 0) return;
    onStartBatchSolve({
      taskIds: selectedIds,
      maxRounds,
      concurrency,
      connectivity,
      thinkingLevel,
    });
  };

  const cooldownSec =
    batchState.running && batchState.cooldownUntil && batchState.cooldownUntil > nowMs
      ? Math.max(1, Math.ceil((batchState.cooldownUntil - nowMs) / 1000))
      : 0;

  const progressPct =
    batchState.total > 0 ? Math.round((batchState.completed / batchState.total) * 100) : 0;

  return (
    <section className="mx-auto max-w-6xl space-y-5">
      <div className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              ARC-AGI-2 Batch Solver Queue
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Load official ARC-AGI-2 evaluation or training suites, run parallel ARGA-grounded Gemini
              program synthesis across all tasks, and export verified pass@2 predictions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleLoadAndSelect('evaluation')}
              disabled={batchState.running || loadingSplit !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
              {loadingSplit === 'evaluation'
                ? 'Loading ARC-2 Eval...'
                : 'Load ARC-AGI-2 Eval (120)'}
            </button>

            <button
              type="button"
              onClick={() => handleLoadAndSelect('training', 100)}
              disabled={batchState.running || loadingSplit !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Database className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
              {loadingSplit === 'training'
                ? 'Loading ARC-2 Train...'
                : 'Load ARC-AGI-2 Train (100)'}
            </button>

            <button
              type="button"
              onClick={() => void handleVerifyQueuedNative()}
              disabled={!hasNativeR7 || verifyingNative || batchState.running || selectedIds.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <CheckCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              {verifyingNative ? 'Verifying Native .lp...' : 'Verify Native .lp'}
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-1.5">
              <label htmlFor="batch-rounds-select" className="font-medium text-slate-600">
                Rounds
              </label>
              <select
                id="batch-rounds-select"
                value={maxRounds}
                onChange={(e) => setMaxRounds(Number(e.target.value))}
                disabled={batchState.running}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value={1}>1</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
                <option value={4}>4</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="batch-concurrency-select" className="font-medium text-slate-600">
                Workers
              </label>
              <select
                id="batch-concurrency-select"
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
                disabled={batchState.running}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value={1}>1 (Rate-Safe)</option>
                <option value={2}>2</option>
                <option value={3}>3</option>
                <option value={4}>4</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="batch-thinking-select" className="font-medium text-slate-600">
                Thinking
              </label>
              <select
                id="batch-thinking-select"
                value={thinkingLevel}
                onChange={(e) => setThinkingLevel(e.target.value as 'MEDIUM' | 'HIGH')}
                disabled={batchState.running}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="batch-connectivity-select" className="font-medium text-slate-600">
                ARGA
              </label>
              <select
                id="batch-connectivity-select"
                value={connectivity}
                onChange={(e) => setConnectivity(Number(e.target.value) as 4 | 8)}
                disabled={batchState.running}
                className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                <option value={4}>4-conn</option>
                <option value={8}>8-conn</option>
              </select>
            </div>

            <span className="font-mono text-[11px] text-slate-500">
              {pinnedRepoCount} pinned repo file{pinnedRepoCount === 1 ? '' : 's'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {batchState.running ? (
              <button
                type="button"
                onClick={onStopBatchSolve}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 whitespace-nowrap shrink-0"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                Stop Queue ({batchState.completed}/{batchState.total})
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleSolveSelected}
                  disabled={selectedIds.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-600 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Synthesize Selected ({selectedIds.length})
                </button>
                <button
                  type="button"
                  onClick={handleSolveAllUnsolved}
                  disabled={tasks.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  {unsolvedIds.length > 0
                    ? `Solve All Unsolved (${unsolvedIds.length})`
                    : `Re-Solve All (${tasks.length})`}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Loaded Tasks</div>
          <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-slate-900">
            {stats.total}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Train Verified</div>
          <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-blue-700">
            {stats.trainPass}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Exact Test Match</div>
          <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-emerald-700">
            {stats.exact}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Unsolved</div>
          <div className="mt-0.5 font-mono text-xl font-bold tabular-nums text-slate-700">
            {stats.unsolved}
          </div>
        </div>
        <div className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="text-[11px] font-medium text-slate-500">Export Status</div>
          <button
            type="button"
            onClick={onOpenSubmission}
            className="mt-1 text-left text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap shrink-0"
          >
            View submission.json →
          </button>
        </div>
      </div>

      {(batchState.running || batchState.total > 0) && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-800">
              {batchState.running
                ? cooldownSec > 0
                  ? `Rate-limit cooldown active — resuming in ${cooldownSec}s...`
                  : `Synthesizing (${batchState.runningIds.length} active worker${batchState.runningIds.length === 1 ? '' : 's'})...`
                : 'Last Batch Run Complete'}
            </span>
            <span className="font-mono tabular-nums text-slate-600">
              {batchState.completed}/{batchState.total} ({progressPct}%) · {batchState.succeeded} ok ·{' '}
              {batchState.failed} err
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full transition-all duration-300 ${
                cooldownSec > 0 ? 'bg-amber-500' : 'bg-blue-600'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          {cooldownSec > 0 && batchState.cooldownReason && (
            <p className="mt-2 text-[11px] text-amber-800">{batchState.cooldownReason}</p>
          )}
        </div>
      )}

      {datasetNotice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {datasetNotice}
        </div>
      )}

      {(datasetError || batchState.fatalError) && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800"
        >
          {batchState.fatalError || datasetError}
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-200/70 p-0.5">
            {(
              [
                { id: 'all', label: `All (${tasks.length})` },
                { id: 'unsolved', label: `Unsolved (${unsolvedIds.length})` },
                { id: 'train_verified', label: `Train Pass (${stats.trainPass})` },
                { id: 'exact_match', label: `Exact (${stats.exact})` },
                {
                  id: 'error',
                  label: `Errors (${Object.keys(batchState.errorsByTaskId).length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds(unsolvedIds)}
              disabled={batchState.running}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Select Unsolved
            </button>
            <div className="relative">
              <label htmlFor="batch-search-input" className="sr-only">
                Filter batch queue
              </label>
              <Search
                className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="batch-search-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter task ID..."
                className="w-40 rounded-md border border-slate-200 bg-white py-1 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="max-h-[540px] overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="w-10 px-4 py-2.5">
                  <input
                    type="checkbox"
                    aria-label="Select all visible tasks"
                    checked={
                      filteredTasks.length > 0 &&
                      filteredTasks.every((t) => selectedIds.includes(t.id))
                    }
                    onChange={(e) => {
                      const visibleIds = filteredTasks.map((t) => t.id);
                      if (e.target.checked) {
                        setSelectedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
                      } else {
                        const visibleSet = new Set(visibleIds);
                        setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
                      }
                    }}
                    disabled={batchState.running}
                  />
                </th>
                <th className="px-4 py-2.5 font-semibold">Task</th>
                <th className="px-4 py-2.5 font-semibold">Source</th>
                <th className="px-4 py-2.5 font-semibold">Train Pass</th>
                <th className="px-4 py-2.5 font-semibold">Mean Accuracy</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5 text-right font-semibold">Open</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTasks.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    No tasks match the current filter.
                  </td>
                </tr>
              ) : (
                filteredTasks.map((task) => {
                  const state = attemptsByTaskId[task.id];
                  const ver = state?.lastVerification;
                  const status = computeTaskStatus(task, state);
                  const isRunning = batchState.runningIds.includes(task.id);
                  const errMsg = batchState.errorsByTaskId[task.id];
                  return (
                    <tr key={task.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Select task ${task.title}`}
                          checked={selectedIds.includes(task.id)}
                          onChange={() => toggleTask(task.id)}
                          disabled={batchState.running}
                        />
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{task.title}</div>
                        <div className="font-mono text-[11px] text-slate-500">
                          {task.id} · {task.train.length}T/{task.test.length}E
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-600">{SOURCE_LABELS[task.source]}</td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                        {ver ? `${ver.passedCount}/${ver.totalCount}` : `0/${task.train.length}`}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                        {ver ? `${ver.meanAccuracy.toFixed(1)}%` : '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        {isRunning ? (
                          <span className="font-medium text-blue-700">Synthesizing...</span>
                        ) : status === 'exact_match' ? (
                          <span className="font-semibold text-emerald-700">Exact Match</span>
                        ) : status === 'train_verified' ? (
                          <span className="font-semibold text-blue-700">Train Pass</span>
                        ) : errMsg ? (
                          <span className="font-medium text-red-700" title={errMsg}>
                            Error: {errMsg.slice(0, 48)}
                            {errMsg.length > 48 ? '...' : ''}
                          </span>
                        ) : status === 'draft' ? (
                          <span className="font-medium text-amber-700">Draft</span>
                        ) : (
                          <span className="text-slate-500">Unsolved</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenTask(task.id)}
                          className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
