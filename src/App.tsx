import React, { useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import { runConcurrentBatch } from './arc/batchQueue';
import {
  buildSubmissionPayload,
  cloneGrid,
  createInitialAttemptState,
} from './arc/engine';
import { SAMPLE_ARC_TASKS } from './arc/sampleTasks';
import {
  ArcGrid,
  ArcTask,
  NativeProgramVariantKind,
  NativeRunReport,
  NativeTaskCatalogEntry,
  RepoFileItem,
  SynthesisResponse,
  TaskAttemptState,
  VerificationReport,
} from './arc/types';
import { BatchProgressState, BatchRunnerView } from './components/BatchRunnerView';
import { DriveBrowserView } from './components/DriveBrowserView';
import { ImportModal, SyncedRepoPayload } from './components/ImportModal';
import { PuzzleStage } from './components/PuzzleStage';
import { SubmissionView } from './components/SubmissionView';
import { SynthesisInspector } from './components/SynthesisInspector';
import { TaskCatalogRail } from './components/TaskCatalogRail';
import { initAuth } from './services/driveClient';

type ActiveTab = 'workbench' | 'drive' | 'batch' | 'submission';

export default function App() {
  const [tasks, setTasks] = useState<ArcTask[]>(() =>
    SAMPLE_ARC_TASKS.map(({ referenceCode: _rc, referenceHypothesis: _rh, ...task }) => task)
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string>(SAMPLE_ARC_TASKS[0].id);
  const [activeTab, setActiveTab] = useState<ActiveTab>('workbench');
  const [activeTestIndex, setActiveTestIndex] = useState(0);
  const [showNumbers, setShowNumbers] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [repoFiles, setRepoFiles] = useState<RepoFileItem[]>([]);
  const [repoStatus, setRepoStatus] = useState<SyncedRepoPayload['status'] | null>(null);
  const [hasNativeR7, setHasNativeR7] = useState(false);
  const [nativeCatalog, setNativeCatalog] = useState<Record<string, NativeTaskCatalogEntry>>({});
  const [abstractions, setAbstractions] = useState<Array<{ id: string; description: string }>>([]);

  const [attemptsByTaskId, setAttemptsByTaskId] = useState<Record<string, TaskAttemptState>>(() => {
    const initial: Record<string, TaskAttemptState> = {};
    for (const t of SAMPLE_ARC_TASKS) {
      initial[t.id] = createInitialAttemptState(t);
    }
    return initial;
  });

  const [driveUser, setDriveUser] = useState<User | null>(null);
  const [needsDriveAuth, setNeedsDriveAuth] = useState(true);

  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const batchAbortRef = useRef<AbortController | null>(null);
  const [loadingSplit, setLoadingSplit] = useState<'evaluation' | 'training' | null>(null);
  const [loadingTaskId, setLoadingTaskId] = useState<string | null>(null);
  const [taskLoadError, setTaskLoadError] = useState<string | null>(null);
  const [datasetNotice, setDatasetNotice] = useState<string | null>(null);
  const [datasetError, setDatasetError] = useState<string | null>(null);
  const [trainOffset, setTrainOffset] = useState(0);
  const [batchState, setBatchState] = useState<BatchProgressState>({
    running: false,
    total: 0,
    completed: 0,
    succeeded: 0,
    failed: 0,
    runningIds: [],
    errorsByTaskId: {},
    fatalError: null,
    cooldownUntil: null,
    cooldownReason: null,
  });

  useEffect(() => {
    const unsubscribe = initAuth(
      (user) => {
        setDriveUser(user);
        setNeedsDriveAuth(false);
      },
      () => {
        setDriveUser(null);
        setNeedsDriveAuth(true);
      }
    );
    return () => unsubscribe();
  }, []);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? tasks[0],
    [tasks, selectedTaskId]
  );

  const selectedAttemptState = useMemo(() => {
    return attemptsByTaskId[selectedTask.id] ?? createInitialAttemptState(selectedTask);
  }, [attemptsByTaskId, selectedTask]);

  const submissionPayload = useMemo(
    () => buildSubmissionPayload(tasks, attemptsByTaskId),
    [tasks, attemptsByTaskId]
  );

  const handleSelectTask = (taskId: string) => {
    setSelectedTaskId(taskId);
    setActiveTestIndex(0);
  };

  const handleUpsertRepoFiles = (incoming: RepoFileItem[]) => {
    setRepoFiles((prev) => {
      const map = new Map<string, RepoFileItem>(prev.map((f) => [f.id, f]));
      for (const file of incoming) {
        const existing = map.get(file.id);
        map.set(
          file.id,
          existing
            ? { ...existing, ...file, pinnedForSolver: file.pinnedForSolver || existing.pinnedForSolver }
            : file
        );
      }
      return Array.from(map.values());
    });
  };

  const handleTogglePinRepoFile = (fileId: string) => {
    setRepoFiles((prev) =>
      prev.map((f) => (f.id === fileId ? { ...f, pinnedForSolver: !f.pinnedForSolver } : f))
    );
  };

  const handleImportTasks = (
    imported: ArcTask[],
    openFirst = true,
    importedRepoFiles?: RepoFileItem[],
    replaceBuiltins = false
  ) => {
    if (importedRepoFiles && importedRepoFiles.length > 0) {
      handleUpsertRepoFiles(importedRepoFiles);
    }
    if (imported.length > 0) {
      setTasks((prev) => {
        const base = replaceBuiltins ? prev.filter((t) => t.source !== 'builtin') : prev;
        const map = new Map<string, ArcTask>();
        for (const task of imported) {
          map.set(task.id, task);
        }
        for (const task of base) {
          if (!map.has(task.id)) {
            map.set(task.id, task);
          }
        }
        return Array.from(map.values());
      });
      setAttemptsByTaskId((prev) => {
        const next = { ...prev };
        for (const task of imported) {
          if (!next[task.id]) {
            next[task.id] = createInitialAttemptState(task);
          }
        }
        return next;
      });
      if (openFirst) {
        setSelectedTaskId(imported[0].id);
        setActiveTestIndex(0);
        setActiveTab('workbench');
      }
    }
  };

  const handleRepoSynced = (payload: SyncedRepoPayload, openFirstTask = false) => {
    setRepoStatus(payload.status);
    const nativeReady = Boolean(payload.hasNativeR7 ?? payload.status?.hasNativeR7);
    setHasNativeR7(nativeReady);
    if (payload.nativeCatalog) {
      setNativeCatalog(payload.nativeCatalog);
    }
    if (payload.abstractions) {
      setAbstractions(payload.abstractions);
    }

    const shouldReplaceBuiltins = nativeReady && payload.tasks.length > 0;
    const isCurrentlyBuiltin = tasksRef.current.some(
      (t) => t.id === selectedTaskId && t.source === 'builtin'
    );
    handleImportTasks(
      payload.tasks,
      openFirstTask || (shouldReplaceBuiltins && isCurrentlyBuiltin),
      payload.repoFiles,
      shouldReplaceBuiltins
    );
  };

  const handleUpdateAttemptGrid = (
    testIdx: number,
    attemptKey: 'attempt_1' | 'attempt_2',
    nextGrid: ArcGrid
  ) => {
    setAttemptsByTaskId((prev) => {
      const current = prev[selectedTask.id] ?? createInitialAttemptState(selectedTask);
      const updatedPairs = current.testAttempts.map((pair, idx) =>
        idx === testIdx ? { ...pair, [attemptKey]: cloneGrid(nextGrid) } : pair
      );
      return {
        ...prev,
        [selectedTask.id]: {
          ...current,
          testAttempts: updatedPairs,
          updatedAt: Date.now(),
        },
      };
    });
  };

  const handleUpdateNativeResult = (
    taskId: string,
    code: string,
    hypothesis: string,
    verification: VerificationReport,
    applyPredictions = false,
    nativeRun?: NativeRunReport,
    variant?: NativeProgramVariantKind
  ) => {
    const taskObj = tasksRef.current.find((t) => t.id === taskId);
    if (!taskObj) return;
    setAttemptsByTaskId((prev) => {
      const current = prev[taskId] ?? createInitialAttemptState(taskObj);
      const updatedPairs = applyPredictions
        ? current.testAttempts.map((pair, idx) => {
            const pred = verification.testPredictions[idx];
            return pred
              ? { attempt_1: cloneGrid(pred), attempt_2: cloneGrid(pred) }
              : pair;
          })
        : current.testAttempts;
      return {
        ...prev,
        [taskId]: {
          ...current,
          testAttempts: updatedPairs,
          activeCode: code,
          activeHypothesis: hypothesis,
          activeVariant: variant ?? current.activeVariant,
          solverKind: 'native',
          lastVerification: verification,
          nativeRun: nativeRun ?? current.nativeRun,
          updatedAt: Date.now(),
        },
      };
    });
  };

  const handleSynthesisComplete = (res: SynthesisResponse) => {
    const taskObj = tasksRef.current.find((t) => t.id === res.taskId);
    if (!taskObj) return;
    const latestIter = res.iterations[res.iterations.length - 1];
    const bestIter = res.iterations.find((it) => it.code === res.bestCode) ?? latestIter;

    setAttemptsByTaskId((prev) => {
      const current = prev[res.taskId] ?? createInitialAttemptState(taskObj);
      const updatedPairs = current.testAttempts.map((pair, idx) => ({
        attempt_1: res.attempt1Predictions[idx]
          ? cloneGrid(res.attempt1Predictions[idx]!)
          : pair.attempt_1,
        attempt_2: res.attempt2Predictions[idx]
          ? cloneGrid(res.attempt2Predictions[idx]!)
          : pair.attempt_2,
      }));
      return {
        ...prev,
        [res.taskId]: {
          ...current,
          testAttempts: updatedPairs,
          activeCode: res.bestCode,
          activeHypothesis: res.bestHypothesis,
          solverKind: res.solverKind,
          lastVerification: bestIter?.verification,
          nativeRun: res.nativeRun ?? bestIter?.nativeRun,
          iterations: res.iterations,
          updatedAt: Date.now(),
        },
      };
    });
  };

  const handleApplyPredictionToAttempt = (
    attemptKey: 'attempt_1' | 'attempt_2',
    predictedGrid: ArcGrid
  ) => {
    handleUpdateAttemptGrid(activeTestIndex, attemptKey, predictedGrid);
  };

  const handleLoadArc2Split = async (
    split: 'evaluation' | 'training',
    limit?: number
  ): Promise<ArcTask[]> => {
    setLoadingSplit(split);
    setDatasetError(null);
    setDatasetNotice(null);
    try {
      const offset = split === 'training' ? trainOffset : 0;
      const params = new URLSearchParams({ split, offset: String(offset) });
      if (limit) params.set('limit', String(limit));

      const res = await fetch(`/api/arc2/dataset?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Failed to load ARC-AGI-2 ${split} dataset.`);
      }
      const loaded = (data.tasks ?? []) as ArcTask[];
      handleImportTasks(loaded, false);
      if (split === 'training') {
        const nextOffset = offset + loaded.length;
        setTrainOffset(nextOffset >= (data.totalAvailable ?? nextOffset) ? 0 : nextOffset);
      }
      setDatasetNotice(
        `Loaded ${loaded.length} ARC-AGI-2 ${split} task(s) (${data.totalAvailable} total in official ${split} split).`
      );
      return loaded;
    } catch (err) {
      setDatasetError(
        err instanceof Error ? err.message : `Unable to load ARC-AGI-2 ${split} split.`
      );
      return [];
    } finally {
      setLoadingSplit(null);
    }
  };

  const handleLoadArc2TaskById = async (rawId: string): Promise<void> => {
    const id = rawId.trim().toLowerCase();
    if (!id) return;
    const existing = tasksRef.current.find((t) => t.id.toLowerCase() === id);
    if (existing) {
      setSelectedTaskId(existing.id);
      setActiveTestIndex(0);
      setActiveTab('workbench');
      return;
    }

    setLoadingTaskId(id);
    setTaskLoadError(null);
    try {
      const res = await fetch(`/api/arc2/task/${encodeURIComponent(id)}`);
      const data = await res.json();
      if (!res.ok || !data?.task) {
        throw new Error(data?.error || `Task ${id} not found.`);
      }
      handleImportTasks([data.task as ArcTask], true);
    } catch (err) {
      setTaskLoadError(err instanceof Error ? err.message : `Failed to load ${id}.`);
    } finally {
      setLoadingTaskId(null);
    }
  };

  useEffect(() => {
    const paramTask = new URLSearchParams(window.location.search).get('task');
    if (paramTask && /^[a-f0-9]{6,16}$/i.test(paramTask.trim())) {
      void handleLoadArc2TaskById(paramTask.trim());
    }
    fetch('/api/repo/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SyncedRepoPayload | null) => {
        if (data?.status?.synced) {
          handleRepoSynced(data, false);
        } else if (data?.abstractions) {
          setAbstractions(data.abstractions);
        }
      })
      .catch(() => undefined);
  }, []);

  const handleStartBatchSolve = (options: {
    taskIds: string[];
    maxRounds: number;
    concurrency: number;
    connectivity: 4 | 8;
    thinkingLevel?: 'MEDIUM' | 'HIGH';
  }) => {
    if (batchState.running || options.taskIds.length === 0) return;

    const taskMap = new Map(tasks.map((t) => [t.id, t]));
    const queueTasks = options.taskIds
      .map((id) => taskMap.get(id))
      .filter((t): t is ArcTask => Boolean(t));

    if (queueTasks.length === 0) return;

    const pinnedRepoContext = repoFiles
      .filter((f) => f.pinnedForSolver && f.content)
      .map((f) => ({ path: f.path, content: f.content ?? '' }));

    const controller = new AbortController();
    batchAbortRef.current = controller;
    let sharedCooldownUntil = 0;

    const sleepAbortable = (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const timer = window.setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          window.clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });

    setBatchState({
      running: true,
      total: queueTasks.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      runningIds: [],
      errorsByTaskId: {},
      fatalError: null,
      cooldownUntil: null,
      cooldownReason: null,
    });

    void runConcurrentBatch<ArcTask, SynthesisResponse>({
      items: queueTasks,
      concurrency: options.concurrency,
      signal: controller.signal,
      onItemStart: (task) => {
        setBatchState((prev) => ({
          ...prev,
          runningIds: [...prev.runningIds, task.id],
        }));
      },
      onItemSuccess: (task, result) => {
        handleSynthesisComplete(result);
        setBatchState((prev) => ({
          ...prev,
          completed: prev.completed + 1,
          succeeded: prev.succeeded + 1,
          runningIds: prev.runningIds.filter((id) => id !== task.id),
          cooldownUntil: null,
          cooldownReason: null,
        }));
      },
      onItemError: (task, err) => {
        const isFatal =
          err.message.includes('GEMINI_API_KEY') ||
          err.message.includes('API key') ||
          err.message.includes('Native r7 runtime not yet synced') ||
          err.message.includes('403');
        setBatchState((prev) => ({
          ...prev,
          completed: prev.completed + 1,
          failed: prev.failed + 1,
          runningIds: prev.runningIds.filter((id) => id !== task.id),
          errorsByTaskId: { ...prev.errorsByTaskId, [task.id]: err.message },
          fatalError: isFatal ? err.message : prev.fatalError,
        }));
        if (isFatal) {
          return { abortAll: true };
        }
      },
      worker: async (task, signal) => {
        const cat = nativeCatalog[task.id];
        const maxClientRateRetries = 2;
        for (let attempt = 0; attempt <= maxClientRateRetries; attempt++) {
          const waitBeforeStart = sharedCooldownUntil - Date.now();
          if (waitBeforeStart > 0) {
            await sleepAbortable(waitBeforeStart, signal);
          }

          const res = await fetch('/api/solve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              task,
              maxRounds: options.maxRounds,
              abstraction: cat?.abstraction || 'auto',
              thinkingLevel: options.thinkingLevel ?? 'MEDIUM',
              repoContext: pinnedRepoContext.length > 0 ? pinnedRepoContext : undefined,
            }),
          });
          const data = await res.json();

          if (res.status === 429 || data?.code === 'RATE_LIMIT') {
            if (attempt < maxClientRateRetries) {
              const retryMs = Math.max(
                15_000,
                Math.min(75_000, Number(data?.retryAfterMs) || 30_000)
              );
              const until = Math.max(sharedCooldownUntil, Date.now() + retryMs);
              sharedCooldownUntil = until;
              setBatchState((prev) => ({
                ...prev,
                cooldownUntil: until,
                cooldownReason:
                  'Gemini API rate limit reached; pausing batch queue automatically before retrying.',
              }));
              await sleepAbortable(until - Date.now(), signal);
              setBatchState((prev) => ({
                ...prev,
                cooldownUntil: null,
                cooldownReason: null,
              }));
              continue;
            }
            throw new Error(
              data?.error ||
                'Gemini API rate limit exceeded after automatic retries. Try 1 worker.'
            );
          }

          if (!res.ok) {
            throw new Error(data?.error || `Failed on ${task.id} (${res.status})`);
          }
          return data as SynthesisResponse;
        }
        throw new Error(`Rate limit retry budget exhausted on ${task.id}`);
      },
    }).finally(() => {
      batchAbortRef.current = null;
      setBatchState((prev) => ({
        ...prev,
        running: false,
        runningIds: [],
        cooldownUntil: null,
        cooldownReason: null,
      }));
    });
  };

  const handleStopBatchSolve = () => {
    batchAbortRef.current?.abort();
  };

  return (
    <div className="flex min-h-screen flex-col lg:h-screen bg-[#F8FAFC] text-slate-900">
      <header className="shrink-0 border-b border-slate-200 bg-white">
        <div className="flex items-center justify-between gap-4 px-4 py-3 md:gap-8 md:px-6">
          <a
            href="#workbench"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('workbench');
            }}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ARC-AGI-2 Workbench
          </a>

          <nav aria-label="Primary sections" className="hidden md:flex items-center gap-6">
            {(
              [
                { id: 'workbench', label: 'Workbench' },
                { id: 'drive', label: 'Drive Library' },
                {
                  id: 'batch',
                  label: batchState.running
                    ? `Batch Runner (${batchState.completed}/${batchState.total})`
                    : 'Batch Runner',
                },
                { id: 'submission', label: 'Submission' },
              ] as const
            ).map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`border-b-2 py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-blue-600 text-slate-900'
                      : 'border-transparent text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Import Task
            </button>
          </div>
        </div>

        <nav
          aria-label="Mobile sections"
          className="flex md:hidden items-center justify-between gap-3 border-t border-slate-100 px-4 py-2 overflow-x-auto"
        >
          {(
            [
              { id: 'workbench', label: 'Workbench' },
              { id: 'drive', label: 'Drive Library' },
              {
                id: 'batch',
                label: batchState.running
                  ? `Batch (${batchState.completed}/${batchState.total})`
                  : 'Batch Runner',
              },
              { id: 'submission', label: 'Submission' },
            ] as const
          ).map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`border-b-2 py-0.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-blue-600 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {activeTab === 'workbench' && !hasNativeR7 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 md:px-6">
          <span>
            {repoStatus?.runtimeNotice ? (
              repoStatus.runtimeNotice
            ) : (
              <>
                Sync <span className="font-mono font-semibold">repository_work*.tar.gz</span> from{' '}
                <span className="font-mono font-semibold">My Drive\arc_backup\arc_extended_arga\docs</span>{' '}
                to load all native <span className="font-mono">r7</span> Clingo{' '}
                <span className="font-mono">.lp</span> programs and{' '}
                <span className="font-mono">ARCGraph_v2</span> scenes.
              </>
            )}
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setActiveTab('drive')}
              className="font-semibold text-blue-700 hover:underline whitespace-nowrap"
            >
              Open Drive Library
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="font-semibold text-emerald-800 hover:underline whitespace-nowrap"
            >
              Upload .tar.gz
            </button>
          </div>
        </div>
      )}

      {activeTab === 'workbench' && (
        <div className="flex flex-1 min-h-0 flex-col lg:flex-row lg:overflow-hidden">
          <TaskCatalogRail
            tasks={tasks}
            selectedTaskId={selectedTask.id}
            attemptsByTaskId={attemptsByTaskId}
            nativeCatalog={nativeCatalog}
            loadingTaskId={loadingTaskId}
            taskLoadError={taskLoadError}
            onLoadArc2TaskById={handleLoadArc2TaskById}
            onSelectTask={handleSelectTask}
            onOpenImport={() => setImportOpen(true)}
            onOpenDrive={() => setActiveTab('drive')}
          />

          <PuzzleStage
            task={selectedTask}
            attemptState={selectedAttemptState}
            activeTestIndex={activeTestIndex}
            showNumbers={showNumbers}
            onToggleShowNumbers={() => setShowNumbers((v) => !v)}
            onSelectTestIndex={setActiveTestIndex}
            onUpdateAttemptGrid={handleUpdateAttemptGrid}
          />

          <SynthesisInspector
            task={selectedTask}
            activeTestIndex={activeTestIndex}
            activeCode={selectedAttemptState.activeCode ?? ''}
            activeHypothesis={selectedAttemptState.activeHypothesis ?? ''}
            activeVariant={selectedAttemptState.activeVariant}
            nativeRun={selectedAttemptState.nativeRun}
            iterations={selectedAttemptState.iterations ?? []}
            verification={selectedAttemptState.lastVerification}
            showNumbers={showNumbers}
            hasNativeR7={hasNativeR7}
            nativeCatalogEntry={nativeCatalog[selectedTask.id]}
            abstractions={abstractions}
            repoFiles={repoFiles}
            onOpenDrive={() => setActiveTab('drive')}
            onRepoSynced={(payload) => handleRepoSynced(payload, payload.tasks.length > 0)}
            onUpdateNativeResult={(code, hypothesis, report, run, usedVar) =>
              handleUpdateNativeResult(
                selectedTask.id,
                code,
                hypothesis,
                report,
                false,
                run,
                usedVar
              )
            }
            onSynthesisComplete={handleSynthesisComplete}
            onApplyToAttempt={handleApplyPredictionToAttempt}
          />
        </div>
      )}

      {activeTab === 'drive' && (
        <main className="flex-1 p-6">
          <DriveBrowserView
            user={driveUser}
            needsAuth={needsDriveAuth}
            submissionJson={JSON.stringify(submissionPayload, null, 2)}
            repoFiles={repoFiles}
            repoStatus={repoStatus}
            onAuthChange={(user, needsAuth) => {
              setDriveUser(user);
              setNeedsDriveAuth(needsAuth);
            }}
            onImportTasks={(imported, openFirst) => handleImportTasks(imported, openFirst)}
            onUpsertRepoFiles={handleUpsertRepoFiles}
            onTogglePinRepoFile={handleTogglePinRepoFile}
            onRepoSynced={(payload) => handleRepoSynced(payload, false)}
          />
        </main>
      )}

      {activeTab === 'batch' && (
        <main className="flex-1 p-6">
          <BatchRunnerView
            tasks={tasks}
            attemptsByTaskId={attemptsByTaskId}
            nativeCatalog={nativeCatalog}
            hasNativeR7={hasNativeR7}
            pinnedRepoCount={repoFiles.filter((f) => f.pinnedForSolver && f.content).length}
            batchState={batchState}
            loadingSplit={loadingSplit}
            datasetNotice={datasetNotice}
            datasetError={datasetError}
            onLoadArc2Split={handleLoadArc2Split}
            onStartBatchSolve={handleStartBatchSolve}
            onStopBatchSolve={handleStopBatchSolve}
            onUpdateTaskVerification={(taskId, code, hyp, report, applyPred, run) =>
              handleUpdateNativeResult(taskId, code, hyp, report, applyPred, run)
            }
            onOpenTask={(taskId) => {
              setSelectedTaskId(taskId);
              setActiveTestIndex(0);
              setActiveTab('workbench');
            }}
            onOpenSubmission={() => setActiveTab('submission')}
          />
        </main>
      )}

      {activeTab === 'submission' && (
        <main className="flex-1 p-6">
          <SubmissionView
            tasks={tasks}
            attemptsByTaskId={attemptsByTaskId}
            submissionPayload={submissionPayload}
            onOpenDriveSave={() => setActiveTab('drive')}
          />
        </main>
      )}

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={(imported, importedRepoFiles) =>
          handleImportTasks(imported, true, importedRepoFiles)
        }
        onRepoSynced={(payload) => handleRepoSynced(payload, payload.tasks.length > 0)}
      />
    </div>
  );
}
