import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal,
  FlipVertical,
  Hash,
  PaintBucket,
  Pencil,
  RotateCw,
  Undo2,
} from 'lucide-react';
import {
  cloneGrid,
  compareGrids,
  createEmptyGrid,
  flipGridHorizontal,
  flipGridVertical,
  floodFillGrid,
  MAX_GRID_DIM,
  MIN_GRID_DIM,
  resizeGrid,
  rotateGrid90,
} from '../arc/engine';
import { ARC_COLORS, ArcColor, ArcGrid, ArcTask, TaskAttemptState } from '../arc/types';
import { ArcGridView } from './ArcGridView';

interface PuzzleStageProps {
  task: ArcTask;
  attemptState: TaskAttemptState;
  activeTestIndex: number;
  showNumbers: boolean;
  onToggleShowNumbers: () => void;
  onSelectTestIndex: (idx: number) => void;
  onUpdateAttemptGrid: (
    testIdx: number,
    attemptKey: 'attempt_1' | 'attempt_2',
    nextGrid: ArcGrid
  ) => void;
}

export const PuzzleStage: React.FC<PuzzleStageProps> = ({
  task,
  attemptState,
  activeTestIndex,
  showNumbers,
  onToggleShowNumbers,
  onSelectTestIndex,
  onUpdateAttemptGrid,
}) => {
  const [activeAttemptKey, setActiveAttemptKey] = useState<'attempt_1' | 'attempt_2'>('attempt_1');
  const [selectedColor, setSelectedColor] = useState<ArcColor>(1);
  const [tool, setTool] = useState<'paint' | 'fill'>('paint');
  const [history, setHistory] = useState<ArcGrid[]>([]);
  const [showSolution, setShowSolution] = useState(false);

  useEffect(() => {
    setShowSolution(false);
    setHistory([]);
  }, [task.id]);

  const testPair = task.test[activeTestIndex] ?? task.test[0];
  const currentAttemptPair = attemptState.testAttempts[activeTestIndex] ?? {
    attempt_1: cloneGrid(testPair.input),
    attempt_2: cloneGrid(testPair.input),
  };
  const activeGrid = currentAttemptPair[activeAttemptKey];
  const rows = activeGrid.length;
  const cols = activeGrid[0]?.length ?? 0;

  const pushHistoryAndSet = (nextGrid: ArcGrid) => {
    setHistory((prev) => [...prev.slice(-19), cloneGrid(activeGrid)]);
    onUpdateAttemptGrid(activeTestIndex, activeAttemptKey, nextGrid);
  };

  const handleCellInteract = (r: number, c: number) => {
    if (tool === 'fill') {
      pushHistoryAndSet(floodFillGrid(activeGrid, r, c, selectedColor));
      return;
    }
    if (activeGrid[r]?.[c] === selectedColor) return;
    const next = cloneGrid(activeGrid);
    next[r][c] = selectedColor;
    onUpdateAttemptGrid(activeTestIndex, activeAttemptKey, next);
  };

  const handlePaintStrokeStart = () => {
    if (tool === 'paint') {
      setHistory((prev) => [...prev.slice(-19), cloneGrid(activeGrid)]);
    }
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const prevGrid = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    onUpdateAttemptGrid(activeTestIndex, activeAttemptKey, prevGrid);
  };

  const groundTruthComparison = useMemo(() => {
    if (!testPair.output) return null;
    return compareGrids(activeGrid, testPair.output);
  }, [activeGrid, testPair.output]);

  return (
    <main className="flex-1 overflow-y-auto bg-[#F8FAFC] p-5 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">{task.title}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span className="font-mono">{task.id}</span>
              <span aria-hidden="true">·</span>
              <span>{task.category ?? 'ARC-AGI-2 Task'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {task.train.length} train / {task.test.length} test
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleShowNumbers}
            aria-pressed={showNumbers}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showNumbers
                ? 'border-blue-600 bg-blue-50 text-blue-800'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Hash className="h-3.5 w-3.5" aria-hidden="true" />
            {showNumbers ? 'Hide Cell Digits' : 'Show Cell Digits'}
          </button>
        </div>

        <section aria-label="Training demonstration pairs">
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900 whitespace-nowrap">Training Demonstrations</h2>
            <span className="hidden text-xs text-slate-500 sm:inline">
              Infer the invariant rule across all pairs
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {task.train.map((pair, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2.5 rounded-lg border border-slate-200 bg-white p-3 min-w-0"
              >
                <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span>Pair {idx + 1}</span>
                  <span className="font-mono tabular-nums text-[11px] font-normal text-slate-500">
                    {pair.input.length}×{pair.input[0]?.length ?? 0} →{' '}
                    {pair.output?.length ?? 0}×{pair.output?.[0]?.length ?? 0}
                  </span>
                </div>

                <div className="flex flex-nowrap items-center justify-start gap-2 overflow-x-auto">
                  <ArcGridView
                    grid={pair.input}
                    label="Input"
                    maxWidthPx={114}
                    showNumbers={showNumbers}
                  />
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  {pair.output && (
                    <ArcGridView
                      grid={pair.output}
                      label="Output"
                      maxWidthPx={114}
                      showNumbers={showNumbers}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section aria-label="Test grid workspace" className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-sm font-semibold text-slate-900">Test Evaluation Workspace</h2>
              {task.test.length > 1 && (
                <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
                  {task.test.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => onSelectTestIndex(idx)}
                      className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                        activeTestIndex === idx
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Test {idx + 1}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {testPair.output && (
                <button
                  type="button"
                  onClick={() => setShowSolution((v) => !v)}
                  aria-pressed={showSolution}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    showSolution
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {showSolution ? (
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {showSolution ? 'Hide Solution' : 'Show Solution'}
                </button>
              )}

              <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1" role="tablist" aria-label="pass@2 attempts">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeAttemptKey === 'attempt_1'}
                  onClick={() => {
                    setHistory([]);
                    setActiveAttemptKey('attempt_1');
                  }}
                  className={`rounded px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    activeAttemptKey === 'attempt_1'
                      ? 'bg-white text-blue-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Attempt 1
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeAttemptKey === 'attempt_2'}
                  onClick={() => {
                    setHistory([]);
                    setActiveAttemptKey('attempt_2');
                  }}
                  className={`rounded px-3 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    activeAttemptKey === 'attempt_2'
                      ? 'bg-white text-blue-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Attempt 2
                </button>
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="ARC Color Palette">
              {ARC_COLORS.map((color) => {
                const isActive = selectedColor === color.id;
                return (
                  <button
                    key={color.id}
                    type="button"
                    onClick={() => setSelectedColor(color.id)}
                    aria-label={`Color ${color.id}: ${color.name}`}
                    aria-pressed={isActive}
                    title={`${color.id}: ${color.name}`}
                    className={`flex h-7 w-7 items-center justify-center rounded font-mono text-xs font-bold transition-transform ${
                      isActive ? 'ring-2 ring-blue-600 ring-offset-2 scale-105' : 'border border-slate-300'
                    }`}
                    style={{ backgroundColor: color.hex, color: color.textHex }}
                  >
                    {color.id}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTool('paint')}
                aria-pressed={tool === 'paint'}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  tool === 'paint'
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Paint
              </button>
              <button
                type="button"
                onClick={() => setTool('fill')}
                aria-pressed={tool === 'fill'}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                  tool === 'fill'
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                <PaintBucket className="h-3.5 w-3.5" aria-hidden="true" />
                Fill
              </button>
              <button
                type="button"
                onClick={handleUndo}
                disabled={history.length === 0}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                Undo
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="grid-rows-input" className="text-slate-600">
                Rows
              </label>
              <input
                id="grid-rows-input"
                type="number"
                min={MIN_GRID_DIM}
                max={MAX_GRID_DIM}
                value={rows}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) {
                    pushHistoryAndSet(resizeGrid(activeGrid, val, cols));
                  }
                }}
                className="w-16 rounded border border-slate-300 bg-white px-2 py-1 font-mono tabular-nums text-slate-900"
              />
              <label htmlFor="grid-cols-input" className="text-slate-600">
                Cols
              </label>
              <input
                id="grid-cols-input"
                type="number"
                min={MIN_GRID_DIM}
                max={MAX_GRID_DIM}
                value={cols}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) {
                    pushHistoryAndSet(resizeGrid(activeGrid, rows, val));
                  }
                }}
                className="w-16 rounded border border-slate-300 bg-white px-2 py-1 font-mono tabular-nums text-slate-900"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => pushHistoryAndSet(cloneGrid(testPair.input))}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
                Copy Input
              </button>
              <button
                type="button"
                onClick={() => pushHistoryAndSet(rotateGrid90(activeGrid))}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <RotateCw className="h-3 w-3" aria-hidden="true" />
                Rotate 90°
              </button>
              <button
                type="button"
                onClick={() => pushHistoryAndSet(flipGridHorizontal(activeGrid))}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <FlipHorizontal className="h-3 w-3" aria-hidden="true" />
                Flip H
              </button>
              <button
                type="button"
                onClick={() => pushHistoryAndSet(flipGridVertical(activeGrid))}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <FlipVertical className="h-3 w-3" aria-hidden="true" />
                Flip V
              </button>
              <button
                type="button"
                onClick={() => pushHistoryAndSet(createEmptyGrid(rows, cols, 0))}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Eraser className="h-3 w-3" aria-hidden="true" />
                Clear
              </button>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-start gap-6">
            <ArcGridView
              grid={testPair.input}
              label={`Test ${activeTestIndex + 1} Input`}
              maxWidthPx={showSolution && testPair.output ? 200 : 240}
              showNumbers={showNumbers}
            />

            <ArrowRight className="mt-10 hidden h-5 w-5 text-slate-400 sm:block" aria-hidden="true" />

            <ArcGridView
              grid={activeGrid}
              label={activeAttemptKey === 'attempt_1' ? 'Attempt 1 (Editable)' : 'Attempt 2 (Editable)'}
              interactive
              maxWidthPx={showSolution && testPair.output ? 200 : 280}
              showNumbers={showNumbers}
              onCellInteract={handleCellInteract}
              onPaintStrokeStart={handlePaintStrokeStart}
            />

            {showSolution && testPair.output && (
              <div className="flex flex-col items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50/40 p-3">
                <ArcGridView
                  grid={testPair.output}
                  label={`Test ${activeTestIndex + 1} Solution`}
                  maxWidthPx={200}
                  showNumbers={showNumbers}
                />
                <button
                  type="button"
                  onClick={() => pushHistoryAndSet(cloneGrid(testPair.output!))}
                  className="inline-flex items-center gap-1 rounded border border-emerald-600 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-50 whitespace-nowrap shrink-0"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  Copy to {activeAttemptKey === 'attempt_1' ? 'Attempt 1' : 'Attempt 2'}
                </button>
              </div>
            )}
          </div>

          {groundTruthComparison && (
            <div
              className={`mt-5 flex items-center justify-between rounded-md border px-4 py-2.5 text-xs ${
                groundTruthComparison.exactMatch
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}
            >
              <span className="inline-flex items-center gap-2 font-medium">
                {groundTruthComparison.exactMatch && (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                )}
                {groundTruthComparison.exactMatch
                  ? `Exact Match! ${activeAttemptKey === 'attempt_1' ? 'Attempt 1' : 'Attempt 2'} matches ground-truth test output.`
                  : `Ground-truth similarity: ${groundTruthComparison.cellAccuracy.toFixed(1)}% (${
                      groundTruthComparison.diffCoords.length
                    } cell difference${groundTruthComparison.diffCoords.length === 1 ? '' : 's'}).`}
              </span>
              <span className="font-mono tabular-nums">
                {groundTruthComparison.matchingCells}/{groundTruthComparison.totalCells}
              </span>
            </div>
          )}
        </section>
      </div>
    </main>
  );
};
