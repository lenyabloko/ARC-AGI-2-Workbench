import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  FlaskConical,
  Network,
  Play,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  ARC_COLORS,
  ArcGrid,
  ArcTask,
  NativeProgramVariantKind,
  NativeRunReport,
  NativeSceneGraph,
  NativeTaskCatalogEntry,
  RepoFileItem,
  SynthesisIteration,
  SynthesisResponse,
  VerificationReport,
} from '../arc/types';
import { uploadArchiveChunked } from '../services/repoUpload';
import { ArcGridView } from './ArcGridView';
import { ArgaGraphCanvas } from './ArgaGraphCanvas';
import type { SyncedRepoPayload } from './ImportModal';
import { SolverAlgorithmSteps } from './SolverAlgorithmSteps';

interface SynthesisInspectorProps {
  task: ArcTask;
  activeTestIndex: number;
  activeCode: string;
  activeHypothesis: string;
  activeVariant?: NativeProgramVariantKind;
  nativeRun?: NativeRunReport;
  iterations: SynthesisIteration[];
  verification?: VerificationReport;
  showNumbers: boolean;
  hasNativeR7: boolean;
  nativeCatalogEntry?: NativeTaskCatalogEntry;
  abstractions: Array<{ id: string; description: string }>;
  repoFiles: RepoFileItem[];
  onOpenDrive: () => void;
  onRepoSynced?: (payload: SyncedRepoPayload) => void;
  onUpdateNativeResult: (
    code: string,
    hypothesis: string,
    verification: VerificationReport,
    nativeRun?: NativeRunReport,
    variant?: NativeProgramVariantKind
  ) => void;
  onSynthesisComplete: (res: SynthesisResponse) => void;
  onApplyToAttempt: (attemptKey: 'attempt_1' | 'attempt_2', grid: ArcGrid) => void;
}

const DEFAULT_LP_STARTER = `% Native r7 Potassco Clingo (.lp)
% Uses fused/barrier.lp object DSL & fused/lexicon.lp words:
% words: 
`;

function extractReadsFromClientLp(lpText: string): string[] {
  const reads = new Set<string>();
  const re = /\bread\s*\(\s*[^,)]+\s*,\s*[^,)]+\s*,\s*([a-zA-Z0-9_'"-]+)(?:\s*,\s*[^)]+)?\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lpText)) !== null) {
    const rel = m[1].replace(/^['"]|['"]$/g, '').trim();
    if (rel && !/^[A-Z_]/.test(rel)) {
      reads.add(rel);
    }
  }
  return Array.from(reads);
}

export const SynthesisInspector: React.FC<SynthesisInspectorProps> = ({
  task,
  activeTestIndex,
  activeCode,
  activeHypothesis,
  activeVariant,
  nativeRun,
  iterations,
  verification,
  showNumbers,
  hasNativeR7,
  nativeCatalogEntry,
  abstractions,
  repoFiles,
  onOpenDrive,
  onRepoSynced,
  onUpdateNativeResult,
  onSynthesisComplete,
  onApplyToAttempt,
}) => {
  const [panelMode, setPanelMode] = useState<'synthesis' | 'arga'>('synthesis');
  const [variant, setVariant] = useState<NativeProgramVariantKind>(activeVariant ?? 'fused');
  const [abstraction, setAbstraction] = useState<string>(
    nativeCatalogEntry?.abstraction || 'auto'
  );
  const [lpDraft, setLpDraft] = useState<string>(activeCode || DEFAULT_LP_STARTER);
  const [lexiconDraft, setLexiconDraft] = useState<string>('');
  const [selectedRepoLpId, setSelectedRepoLpId] = useState<string>('');
  const [readingMd, setReadingMd] = useState<string | undefined>(undefined);
  const [gapsMd, setGapsMd] = useState<string | undefined>(undefined);
  const [showRoomLexicon, setShowRoomLexicon] = useState(false);
  const [showNotesOpen, setShowNotesOpen] = useState(false);
  const [showAspFacts, setShowAspFacts] = useState(false);
  const [showBarrierPreview, setShowBarrierPreview] = useState(false);
  const [probeSummary, setProbeSummary] = useState<string | null>(null);

  const [selectedGridKey, setSelectedGridKey] = useState<string>('d0_in');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [sceneData, setSceneData] = useState<NativeSceneGraph | null>(null);
  const [loadingScene, setLoadingScene] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);

  const [hypothesisDraft, setHypothesisDraft] = useState(activeHypothesis || '');
  const [userHint, setUserHint] = useState('');
  const [maxRounds, setMaxRounds] = useState(3);
  const [selectedRound, setSelectedRound] = useState<number>(1);
  const [inspectPairIdx, setInspectPairIdx] = useState<number | null>(null);
  const [isRunningNative, setIsRunningNative] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [inspectorUploadPct, setInspectorUploadPct] = useState<number | null>(null);
  const [preferLastVerification, setPreferLastVerification] = useState(false);
  const [solveError, setSolveError] = useState<string | null>(null);

  const pinnedRepoFiles = useMemo(
    () => repoFiles.filter((f) => f.pinnedForSolver && f.content),
    [repoFiles]
  );

  const repoLpFiles = useMemo(
    () =>
      repoFiles.filter(
        (f) => f.extension === 'lp' || f.extension === 'asp' || f.extension === 'clingo'
      ),
    [repoFiles]
  );

  const barrierContent = useMemo(
    () =>
      repoFiles.find((f) => f.path.toLowerCase().endsWith('fused/barrier.lp'))?.content ?? '',
    [repoFiles]
  );

  const defaultStarter = useMemo(
    () =>
      barrierContent.includes('selective_attention')
        ? `${DEFAULT_LP_STARTER}selective_attention.\n`
        : DEFAULT_LP_STARTER,
    [barrierContent]
  );

  const activeReads = useMemo(() => {
    const fromRun = nativeRun?.reads ?? [];
    const fromScene = sceneData?.reads ?? [];
    const fromEditor = extractReadsFromClientLp(`${lexiconDraft}\n${lpDraft}`);
    return Array.from(new Set([...fromEditor, ...fromScene, ...fromRun]));
  }, [nativeRun?.reads, sceneData?.reads, lexiconDraft, lpDraft]);

  // Synchronize task metadata + native .lp program when task changes
  useEffect(() => {
    const firstVariant = nativeCatalogEntry?.variants[0];
    const nextVariant = activeVariant ?? firstVariant?.variant ?? 'fused';
    const variantObj =
      nativeCatalogEntry?.variants.find((v) => v.variant === nextVariant) ?? firstVariant;

    setVariant(nextVariant);
    setAbstraction(variantObj?.abstraction || nativeCatalogEntry?.abstraction || 'auto');
    setLpDraft(activeCode || variantObj?.programCode || defaultStarter);
    setLexiconDraft(variantObj?.lexiconCode ?? '');
    setReadingMd(variantObj?.readingMd);
    setGapsMd(variantObj?.gapsMd);
    setHypothesisDraft(activeHypothesis || '');
    setSelectedRepoLpId('');
    setProbeSummary(null);
    setSolveError(null);
    setInspectPairIdx(null);
    setSelectedNodeId(null);
    setSelectedGridKey('d0_in');
    setSceneData(null);
    setSceneError(null);
    setPreferLastVerification(false);
    setSelectedRound(iterations.length > 0 ? iterations[iterations.length - 1].round : 1);

    // Fetch authoritative full native program details from disk if synced
    if (hasNativeR7) {
      let cancelled = false;
      fetch(`/api/native/program/${encodeURIComponent(task.id)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((entry: NativeTaskCatalogEntry | null) => {
          if (cancelled || !entry) return;
          const vObj =
            entry.variants.find((v) => v.variant === nextVariant) ?? entry.variants[0];
          if (vObj) {
            if (!activeCode) {
              setLpDraft(vObj.programCode);
            }
            setLexiconDraft(vObj.lexiconCode ?? '');
            setReadingMd(vObj.readingMd);
            setGapsMd(vObj.gapsMd);
            if (vObj.abstraction || entry.abstraction) {
              setAbstraction(vObj.abstraction || entry.abstraction || 'auto');
            }
          }
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }
  }, [task.id, nativeCatalogEntry, hasNativeR7]);

  const gridTargetOptions = useMemo(() => {
    const list: Array<{ key: string; label: string; grid: ArcGrid }> = [];
    task.train.forEach((p, idx) => {
      list.push({ key: `d${idx}_in`, label: `Demo ${idx} Input (d${idx}_in)`, grid: p.input });
      if (p.output) {
        list.push({ key: `d${idx}_out`, label: `Demo ${idx} Output (d${idx}_out)`, grid: p.output });
      }
    });
    task.test.forEach((p, idx) => {
      list.push({ key: `t${idx}_in`, label: `Test ${idx} Input (t${idx}_in)`, grid: p.input });
    });
    return list;
  }, [task]);

  const activeGridTarget =
    gridTargetOptions.find((o) => o.key === selectedGridKey) ?? gridTargetOptions[0];

  const loadNativeScene = useCallback(async () => {
    if (!hasNativeR7 || !activeGridTarget) return;
    setLoadingScene(true);
    setSceneError(null);
    try {
      const res = await fetch('/api/native/scene', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task,
          gridKey: activeGridTarget.key,
          abstraction,
          lpCode: lpDraft,
          lexiconCode: lexiconDraft || undefined,
          variant,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Failed to inspect native scene (${res.status}).`);
      }
      setSceneData(data as NativeSceneGraph);
    } catch (err) {
      setSceneError(err instanceof Error ? err.message : 'Unable to load ARCGraph_v2 scene.');
    } finally {
      setLoadingScene(false);
    }
  }, [hasNativeR7, activeGridTarget, task, abstraction, lpDraft, lexiconDraft, variant]);

  useEffect(() => {
    if (panelMode === 'arga' && hasNativeR7) {
      void loadNativeScene();
    }
  }, [panelMode, hasNativeR7, selectedGridKey, abstraction, loadNativeScene]);

  const selectedNode = useMemo(
    () => sceneData?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [sceneData, selectedNodeId]
  );

  const handleVariantSwitch = (nextVar: NativeProgramVariantKind) => {
    setVariant(nextVar);
    const vObj = nativeCatalogEntry?.variants.find((v) => v.variant === nextVar);
    if (vObj) {
      setLpDraft(vObj.programCode);
      setLexiconDraft(vObj.lexiconCode ?? '');
      setReadingMd(vObj.readingMd);
      setGapsMd(vObj.gapsMd);
      if (vObj.abstraction) setAbstraction(vObj.abstraction);
    }
  };

  const handleRunNative = async () => {
    setIsRunningNative(true);
    setSolveError(null);
    try {
      const res = await fetch('/api/native/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task,
          lpCode: lpDraft,
          lexiconCode: lexiconDraft || undefined,
          variant,
          abstraction,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Native Clingo run failed (${res.status}).`);
      }
      const typed = data as NativeRunReport;
      setPreferLastVerification(true);
      onUpdateNativeResult(
        lpDraft,
        hypothesisDraft || `Native r7 (${typed.abstraction}, ${typed.variant}) · ${typed.status}`,
        typed.report,
        typed,
        typed.variant
      );
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : 'Failed to execute native r7 Clingo.');
    } finally {
      setIsRunningNative(false);
    }
  };

  const handleSynthesize = async () => {
    setIsSynthesizing(true);
    setSolveError(null);
    try {
      const response = await fetch('/api/solve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task,
          maxRounds,
          abstraction,
          variant,
          lpCode: lpDraft,
          lexiconCode: lexiconDraft || undefined,
          userHint: userHint.trim() || undefined,
          repoContext: pinnedRepoFiles.map((f) => ({
            path: f.path,
            content: f.content ?? '',
          })),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || `Native solver request failed (${response.status}).`);
      }
      const typed = data as SynthesisResponse;
      setLpDraft(typed.bestCode);
      setHypothesisDraft(typed.bestHypothesis);
      if (typed.iterations.length > 0) {
        setSelectedRound(typed.iterations[typed.iterations.length - 1].round);
      }
      onSynthesisComplete(typed);
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : 'Failed to synthesize native .lp rules.');
    } finally {
      setIsSynthesizing(false);
    }
  };

  const handleProbeLexicon = async () => {
    setIsProbing(true);
    setProbeSummary(null);
    setSolveError(null);
    try {
      const res = await fetch('/api/native/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task,
          lpCode: lpDraft,
          lexiconCode: lexiconDraft || undefined,
          abstraction,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Lexicon probe failed (${res.status}).`);
      }
      setProbeSummary(JSON.stringify(data.probeResult, null, 2));
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : 'Native lexicon probe failed.');
    } finally {
      setIsProbing(false);
    }
  };

  const handleResetTemplate = () => {
    const vObj =
      nativeCatalogEntry?.variants.find((v) => v.variant === variant) ??
      nativeCatalogEntry?.variants[0];
    if (vObj) {
      setLpDraft(vObj.programCode);
      setLexiconDraft(vObj.lexiconCode ?? '');
    } else {
      setLpDraft(DEFAULT_LP_STARTER);
      setLexiconDraft('');
    }
    setSelectedRepoLpId('');
    setProbeSummary(null);
  };

  const handleSelectRepoLp = (fileId: string) => {
    setSelectedRepoLpId(fileId);
    const found = repoLpFiles.find((f) => f.id === fileId);
    if (found?.content) {
      setLpDraft(found.content);
    }
  };

  const handleInspectorArchiveUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSolveError(null);
    setInspectorUploadPct(0);
    try {
      const payload = await uploadArchiveChunked(file, (pct) => setInspectorUploadPct(pct));
      onRepoSynced?.(payload);
    } catch (err) {
      setSolveError(err instanceof Error ? err.message : 'Failed to upload archive.');
    } finally {
      setInspectorUploadPct(null);
    }
  };

  const activeIteration = iterations.find((it) => it.round === selectedRound);
  const displayedVerification = preferLastVerification
    ? verification
    : activeIteration?.verification ?? verification;
  const displayedNativeRun = preferLastVerification
    ? nativeRun
    : activeIteration?.nativeRun ?? nativeRun;
  const activeTestPrediction = displayedVerification?.testPredictions[activeTestIndex] ?? null;

  return (
    <aside
      aria-label="Native Clingo program inspector"
      className="flex w-full flex-col border-t border-slate-200 bg-white xl:w-[440px] xl:shrink-0 xl:border-t-0 xl:border-l"
    >
      <div className="border-b border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={panelMode === 'synthesis'}
              onClick={() => setPanelMode('synthesis')}
              className={`rounded px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                panelMode === 'synthesis'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Native Clingo (.lp)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={panelMode === 'arga'}
              onClick={() => setPanelMode('arga')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                panelMode === 'arga'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Network className="h-3.5 w-3.5" aria-hidden="true" />
              ARCGraph_v2 Graph
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="max-rounds-select" className="text-xs text-slate-500">
              Rounds
            </label>
            <select
              id="max-rounds-select"
              value={maxRounds}
              onChange={(e) => setMaxRounds(Number(e.target.value))}
              disabled={isSynthesizing}
              className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
              <option value={4}>4</option>
            </select>
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
          <span className="font-mono">
            {hasNativeR7
              ? `r7 (${abstraction}) · ${pinnedRepoFiles.length} pinned`
              : 'Waiting for r7 archive'}
          </span>
          <button
            type="button"
            onClick={onOpenDrive}
            className="font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
          >
            {hasNativeR7 ? 'Drive Library' : 'Follow arc_backup/.../docs'}
          </button>
        </div>

        {panelMode === 'synthesis' && (
          <>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="native-variant-select" className="block text-[10px] font-medium text-slate-500">
                  Program Variant
                </label>
                <select
                  id="native-variant-select"
                  value={variant}
                  onChange={(e) => handleVariantSwitch(e.target.value as NativeProgramVariantKind)}
                  className="mt-0.5 w-full rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value="fused">Fused (.lp){nativeCatalogEntry?.hasFusedLp ? ' ✓' : ''}</option>
                  <option value="room">Reading Room{nativeCatalogEntry?.hasRoom ? ' ✓' : ''}</option>
                  <option value="scene">Scene (rooms_scene){nativeCatalogEntry?.hasScene ? ' ✓' : ''}</option>
                </select>
              </div>
              <div>
                <label htmlFor="native-abs-select" className="block text-[10px] font-medium text-slate-500">
                  Abstraction (choose.py)
                </label>
                <select
                  id="native-abs-select"
                  value={abstraction}
                  onChange={(e) => setAbstraction(e.target.value)}
                  className="mt-0.5 w-full rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  <option value="auto">auto (choose.py MDL)</option>
                  {abstractions.map((a) => (
                    <option key={a.id} value={a.id} title={a.description}>
                      {a.id}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-2.5">
              <label htmlFor="synthesis-hint-input" className="sr-only">
                Optional declarative rule hint
              </label>
              <input
                id="synthesis-hint-input"
                type="text"
                value={userHint}
                onChange={(e) => setUserHint(e.target.value)}
                disabled={isSynthesizing}
                placeholder="Optional rule hint for Gemini .lp synthesis..."
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={handleRunNative}
                disabled={isRunningNative || isSynthesizing}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {isRunningNative ? 'Running r7...' : 'Run Native Clingo'}
              </button>
              <button
                type="button"
                onClick={handleSynthesize}
                disabled={isSynthesizing || isRunningNative}
                className="inline-flex items-center justify-center gap-1.5 rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                {isSynthesizing ? 'Synthesizing...' : 'Synthesize .lp'}
              </button>
            </div>
          </>
        )}

        {solveError && (
          <div
            role="alert"
            className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
          >
            {solveError}
          </div>
        )}
      </div>

      {panelMode === 'arga' ? (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200 p-4 space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="arga-grid-select" className="text-xs font-semibold text-slate-800">
                Inspect Grid Scene
              </label>
              <button
                type="button"
                onClick={() => void loadNativeScene()}
                disabled={!hasNativeR7 || loadingScene}
                className="text-[11px] font-medium text-blue-700 hover:underline disabled:opacity-50"
              >
                {loadingScene ? 'Refreshing...' : 'Refresh Scene'}
              </button>
            </div>

            <select
              id="arga-grid-select"
              value={activeGridTarget.key}
              onChange={(e) => {
                setSelectedGridKey(e.target.value);
                setSelectedNodeId(null);
              }}
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
            >
              {gridTargetOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label} ({opt.grid.length}×{opt.grid[0]?.length ?? 0})
                </option>
              ))}
            </select>

            <div className="flex items-start gap-4">
              <ArcGridView
                grid={activeGridTarget.grid}
                label={selectedNode ? `${selectedNode.id}` : activeGridTarget.key}
                maxWidthPx={156}
                showNumbers={showNumbers}
                highlightCoords={selectedNode?.cells}
              />
              <div className="flex-1 space-y-1 text-[11px] text-slate-600">
                {sceneData ? (
                  <>
                    <p className="font-mono text-slate-800">
                      abstraction: {sceneData.abstraction}
                    </p>
                    <p className="font-mono">
                      nodes: {sceneData.nodes.length} · edges: {sceneData.edges.length}
                    </p>
                    {sceneData.delta && (
                      <p className="font-mono text-slate-700">delta: {sceneData.delta}</p>
                    )}
                    {activeReads.length > 0 && (
                      <p className="font-mono text-blue-800">
                        reads: {activeReads.join(', ')}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-slate-500">
                    {hasNativeR7
                      ? 'Loading native ARCGraph_v2 scene...'
                      : 'Sync repository_work*.tar.gz to inspect native nodes.'}
                  </p>
                )}
              </div>
            </div>

            <ArgaGraphCanvas
              scene={sceneData}
              hasNativeR7={hasNativeR7}
              loadingScene={loadingScene}
              sceneError={sceneError}
              activeProgramReads={activeReads}
              selectedNodeId={selectedNodeId}
              onSelectNode={(id) => setSelectedNodeId(id)}
              onOpenDrive={onOpenDrive}
            />
          </div>

          {sceneData && (
            <>
              <div className="pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">
                    Scene Nodes ({sceneData.nodes.length})
                  </h3>
                  {selectedNodeId && (
                    <button
                      type="button"
                      onClick={() => setSelectedNodeId(null)}
                      className="text-[11px] font-medium text-blue-700 hover:underline"
                    >
                      Clear highlight
                    </button>
                  )}
                </div>

                <div className="mt-2 max-h-40 overflow-y-auto divide-y divide-slate-100 rounded-md border border-slate-200">
                  {sceneData.nodes.map((node) => {
                    const colorSpec = ARC_COLORS[node.colours[0] ?? 0] ?? ARC_COLORS[0];
                    const isSel = selectedNodeId === node.id;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => setSelectedNodeId(isSel ? null : node.id)}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs ${
                          isSel ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2 font-mono font-semibold truncate">
                          <span
                            className="h-3 w-3 shrink-0 rounded-xs border border-slate-300"
                            style={{ backgroundColor: colorSpec.hex }}
                          />
                          {node.id}
                          <span className="text-[10px] font-normal text-slate-500">
                            [{node.level}]
                          </span>
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-slate-500 shrink-0">
                          {node.size}c · {node.holes}h{node.fillsBox ? ' · box' : ''}
                          {node.touchesFrame ? ' · frame' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">
                    Air-Gap Facts (gol_handler.facts)
                  </h3>
                </div>
                <pre className="max-h-44 overflow-auto rounded border border-slate-200 bg-slate-900 p-2.5 font-mono text-[10px] leading-snug text-slate-100">
                  {sceneData.aspFacts || '% (empty)'}
                </pre>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
          <SolverAlgorithmSteps
            task={task}
            abstraction={displayedNativeRun?.abstraction || abstraction}
            variant={variant}
            hasNativeR7={hasNativeR7}
            nativeRun={displayedNativeRun}
            iterations={iterations}
            verification={displayedVerification}
          />

          {iterations.length > 0 && (
            <div className="px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-600">Synthesis Rounds</span>
                <div className="flex items-center gap-1 rounded-md bg-slate-100 p-0.5">
                  {iterations.map((it) => (
                    <button
                      key={it.round}
                      type="button"
                      onClick={() => {
                        setPreferLastVerification(false);
                        setSelectedRound(it.round);
                        setLpDraft(it.code);
                        setHypothesisDraft(it.hypothesis);
                      }}
                      className={`rounded px-2 py-1 font-mono text-[11px] font-medium whitespace-nowrap shrink-0 ${
                        selectedRound === it.round
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      R{it.round} ({it.verification.passedCount}/{it.verification.totalCount})
                    </button>
                  ))}
                </div>
              </div>
              {activeIteration && (
                <div className="mt-2 space-y-1">
                  <p className="text-xs leading-relaxed text-slate-800">
                    {activeIteration.hypothesis}
                  </p>
                  {activeIteration.observations.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-600">
                      {activeIteration.observations.map((obs, idx) => (
                        <li key={idx}>{obs}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800">Demo Pair Verification</h3>
              {displayedVerification ? (
                <span
                  className={`font-mono text-xs tabular-nums font-semibold ${
                    displayedVerification.allPassed ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {displayedVerification.passedCount}/{displayedVerification.totalCount} Pass ·{' '}
                  {displayedVerification.meanAccuracy.toFixed(1)}%
                </span>
              ) : (
                <span className="text-xs text-slate-400">Not run yet</span>
              )}
            </div>

            {displayedVerification ? (
              <div className="mt-2.5 space-y-1.5">
                {displayedVerification.pairs.map((pair) => {
                  const isExpanded = inspectPairIdx === pair.index;
                  const diffInfo = displayedNativeRun?.diffByPair?.[pair.index];
                  return (
                    <div key={pair.index} className="rounded-md border border-slate-200 bg-slate-50">
                      <button
                        type="button"
                        onClick={() => setInspectPairIdx(isExpanded ? null : pair.index)}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-100"
                      >
                        <span className="flex items-center gap-1.5 font-medium text-slate-800">
                          {pair.passed ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
                          )}
                          Demo {pair.index} (d{pair.index}_in)
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-slate-600">
                          {pair.passed ? 'Pass' : `Fail (${pair.diffCoords.length} diff)`} ·{' '}
                          {pair.cellAccuracy.toFixed(1)}%
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="space-y-2 border-t border-slate-200 bg-white p-3">
                          {diffInfo?.summary && (
                            <p className="font-mono text-[11px] text-slate-600">
                              diff_rendered: {diffInfo.summary}
                            </p>
                          )}
                          {pair.error && !pair.predicted ? (
                            <p className="font-mono text-[11px] text-red-700">{pair.error}</p>
                          ) : pair.predicted ? (
                            <div className="flex flex-wrap items-start gap-4">
                              <ArcGridView
                                grid={pair.predicted}
                                label="Native Rendered"
                                maxWidthPx={150}
                                showNumbers={showNumbers}
                                diffCoords={pair.diffCoords}
                              />
                              <ArcGridView
                                grid={task.train[pair.index].output!}
                                label="Expected"
                                maxWidthPx={150}
                                showNumbers={showNumbers}
                              />
                            </div>
                          ) : (
                            <p className="text-xs text-slate-500">No rendered grid produced.</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500">
                Click Run Native Clingo to execute the r7 .lp program over this task&apos;s{' '}
                ARCGraph_v2 scene, or click Synthesize .lp to draft new rules behind the air gap.
              </p>
            )}
          </div>

          {(readingMd || gapsMd) && (
            <div className="p-4">
              <button
                type="button"
                onClick={() => setShowNotesOpen((v) => !v)}
                aria-expanded={showNotesOpen}
                className="flex w-full items-center justify-between text-xs font-semibold text-slate-800"
              >
                <span className="inline-flex items-center gap-1.5">
                  {showNotesOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  )}
                  Room Reading &amp; Gaps Notes
                </span>
                <span className="font-mono text-[11px] font-normal text-slate-500">
                  {[readingMd ? 'READING.md' : '', gapsMd ? 'GAPS.md' : ''].filter(Boolean).join(' · ')}
                </span>
              </button>
              {showNotesOpen && (
                <div className="mt-2.5 space-y-2">
                  {readingMd && (
                    <pre className="max-h-36 overflow-auto rounded border border-slate-200 bg-slate-50 p-2.5 font-mono text-[10px] leading-relaxed text-slate-700 whitespace-pre-wrap">
                      {readingMd}
                    </pre>
                  )}
                  {gapsMd && (
                    <pre className="max-h-36 overflow-auto rounded border border-amber-200 bg-amber-50 p-2.5 font-mono text-[10px] leading-relaxed text-amber-900 whitespace-pre-wrap">
                      {gapsMd}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <Code2 className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                Native Clingo (.lp)
              </span>

              <div className="flex flex-wrap items-center gap-2">
                {variant !== 'fused' && (
                  <button
                    type="button"
                    onClick={() => setShowRoomLexicon((v) => !v)}
                    className="text-[11px] font-medium text-blue-700 hover:underline whitespace-nowrap"
                  >
                    {showRoomLexicon ? 'Hide lexicon.lp' : 'Edit lexicon.lp'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAspFacts((v) => !v)}
                  className="text-[11px] font-medium text-blue-700 hover:underline whitespace-nowrap"
                >
                  {showAspFacts ? 'Hide Facts' : 'Air-Gap Facts'}
                </button>
                {barrierContent && (
                  <button
                    type="button"
                    onClick={() => setShowBarrierPreview((v) => !v)}
                    className="text-[11px] font-medium text-blue-700 hover:underline whitespace-nowrap"
                  >
                    {showBarrierPreview ? 'Hide Barrier' : 'Barrier Ops'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleProbeLexicon}
                  disabled={!hasNativeR7 || isProbing}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:text-slate-900 disabled:opacity-40 whitespace-nowrap"
                >
                  <FlaskConical className="h-3 w-3" aria-hidden="true" />
                  {isProbing ? 'Probing...' : 'Probe'}
                </button>
                <button
                  type="button"
                  onClick={handleResetTemplate}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 whitespace-nowrap"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  Reset
                </button>
              </div>
            </div>

            {hasNativeR7 && repoLpFiles.length > 0 ? (
              <div className="flex items-center gap-2">
                <label htmlFor="repo-lp-select" className="text-[11px] font-medium text-slate-600 shrink-0">
                  Synced .lp:
                </label>
                <select
                  id="repo-lp-select"
                  value={selectedRepoLpId}
                  onChange={(e) => handleSelectRepoLp(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-600 focus:outline-none"
                >
                  <option value="">Active task ({task.id})</option>
                  {repoLpFiles.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.path}
                    </option>
                  ))}
                </select>
              </div>
            ) : !hasNativeR7 ? (
              <div className="flex flex-col gap-1.5 rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                <span className="leading-snug">
                  Follow <span className="font-mono font-semibold">My Drive\arc_backup\arc_extended_arga\docs</span>{' '}
                  or upload <span className="font-mono font-semibold">repository_work_1202_1900.tar.gz</span>{' '}
                  to activate native <span className="font-mono">r7</span> execution.
                </span>
                <div className="flex items-center gap-3">
                  <label
                    htmlFor="inspector-archive-upload"
                    className="cursor-pointer font-semibold text-emerald-800 hover:underline whitespace-nowrap"
                  >
                    {inspectorUploadPct !== null ? `Uploading ${inspectorUploadPct}%` : 'Upload .tar.gz'}
                    <input
                      id="inspector-archive-upload"
                      type="file"
                      accept=".tar.gz,.tgz,application/gzip,application/x-gzip"
                      disabled={inspectorUploadPct !== null}
                      onChange={handleInspectorArchiveUpload}
                      className="sr-only"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={onOpenDrive}
                    className="font-semibold text-blue-700 hover:underline whitespace-nowrap"
                  >
                    Open Drive Library
                  </button>
                </div>
              </div>
            ) : null}

            {displayedNativeRun && (
              <p className="font-mono text-[11px] text-emerald-700">
                {displayedNativeRun.solverVersion} · abs={displayedNativeRun.abstraction} · status=
                {displayedNativeRun.status} · {displayedNativeRun.solveTimeMs}ms
              </p>
            )}

            {probeSummary && (
              <pre className="max-h-32 overflow-auto rounded border border-blue-200 bg-blue-50 p-2 font-mono text-[10px] leading-snug text-blue-900">
                {probeSummary}
              </pre>
            )}

            {showAspFacts && (
              <pre className="max-h-36 overflow-auto rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[10px] leading-snug text-slate-700">
                {displayedNativeRun?.sampleFacts ||
                  sceneData?.aspFacts ||
                  '% Run Native Clingo or switch to ARCGraph_v2 Graph to view gol_handler.facts'}
              </pre>
            )}

            {showBarrierPreview && barrierContent && (
              <pre className="max-h-36 overflow-auto rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[10px] leading-snug text-slate-700">
                {barrierContent}
              </pre>
            )}

            {showRoomLexicon && (
              <div>
                <label htmlFor="room-lexicon-editor" className="block mb-1 text-[10px] font-medium text-slate-500">
                  Room lexicon.lp
                </label>
                <textarea
                  id="room-lexicon-editor"
                  value={lexiconDraft}
                  onChange={(e) => setLexiconDraft(e.target.value)}
                  spellCheck={false}
                  rows={5}
                  className="w-full rounded-md border border-slate-200 bg-slate-900 p-2.5 font-mono text-[11px] leading-relaxed text-amber-200 focus:border-blue-600 focus:outline-none"
                />
              </div>
            )}

            <label htmlFor="clingo-lp-editor" className="sr-only">
              Native Clingo (.lp) Answer Set Program
            </label>
            <textarea
              id="clingo-lp-editor"
              value={lpDraft}
              onChange={(e) => setLpDraft(e.target.value)}
              spellCheck={false}
              rows={10}
              className="w-full rounded-md border border-slate-200 bg-slate-900 p-3 font-mono text-xs leading-relaxed text-emerald-200 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800">
                Test {activeTestIndex + 1} Native Output Preview
              </h3>
            </div>

            {activeTestPrediction ? (
              <div className="mt-3 space-y-3">
                <ArcGridView
                  grid={activeTestPrediction}
                  label="Native Clingo Output"
                  maxWidthPx={200}
                  showNumbers={showNumbers}
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onApplyToAttempt('attempt_1', activeTestPrediction)}
                    className="flex-1 rounded-md border border-blue-600 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 whitespace-nowrap shrink-0"
                  >
                    Apply to Attempt 1
                  </button>
                  <button
                    type="button"
                    onClick={() => onApplyToAttempt('attempt_2', activeTestPrediction)}
                    className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    Apply to Attempt 2
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500">
                Click Run Native Clingo or Synthesize .lp to preview the predicted test grid.
              </p>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
