import React, { useState } from 'react';
import { ChevronDown, ChevronRight, GitBranch } from 'lucide-react';
import { ArcTask, NativeRunReport, SynthesisIteration, VerificationReport } from '../arc/types';

interface SolverAlgorithmStepsProps {
  task: ArcTask;
  abstraction: string;
  variant: string;
  hasNativeR7: boolean;
  nativeRun?: NativeRunReport;
  iterations: SynthesisIteration[];
  verification?: VerificationReport;
}

interface AlgorithmStepDef {
  id: string;
  title: string;
  meta: string;
  summary: string;
  bullets: string[];
  hasTraceSubsteps?: boolean;
}

export const SolverAlgorithmSteps: React.FC<SolverAlgorithmStepsProps> = ({
  task,
  abstraction,
  variant,
  hasNativeR7,
  nativeRun,
  iterations,
  verification,
}) => {
  // Strictly collapsed until clicked open
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const toggle = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const anyExpanded = Object.values(expandedIds).some(Boolean);
  const tracePasses = nativeRun?.tracePasses ?? [];
  const reads = nativeRun?.reads ?? [];
  const words = nativeRun?.words ?? [];

  const steps: AlgorithmStepDef[] = [
    {
      id: 'step-mdl',
      title: '1. MDL Abstraction Selection (choose.py)',
      meta: abstraction,
      summary:
        'Evaluates Minimal Description Length across 22 ARCGraph_v2 ontologies (film, nbccg, nbccg8, mcccg, quad, etc.) or applies fused/abstractions.json.',
      bullets: [
        `Active abstraction: "${abstraction}" (variant: ${variant}).`,
        hasNativeR7
          ? 'Backed directly by r7/decl/brain/choose.py and fused/abstractions.json.'
          : 'Waiting for repository_work*.tar.gz ingestion to enable choose.py.',
      ],
    },
    {
      id: 'step-scene',
      title: '2. ARCGraph_v2 & Air-Gap Facts (gol_handler.facts)',
      meta: reads.length > 0 ? `${reads.length} read(s)` : 'handler_server',
      summary:
        'Builds whole, part, canvas, and token objects in Python and exports structural ASP facts across the air gap without exposing raw grid scripts.',
      bullets: [
        'Emits object attributes: colours, size, holes, shapes, fills_box, touches_frame, frame_sides, extent, symmetric, kinds.',
        reads.length > 0
          ? `Active program read(...) relations: ${reads.join(', ')}.`
          : 'Extracts typed edge relations lazily as requested by active .lp rules.',
      ],
    },
    {
      id: 'step-words',
      title: '3. Lexicon Word Expansion & Barrier (with_words + barrier.lp)',
      meta: words.length > 0 ? `${words.length} word(s)` : 'barrier.lp',
      summary:
        'Resolves "% words: ..." definitions from fused/lexicon.lp via gol_handler.with_words and prepends fused/barrier.lp object-DSL rules.',
      bullets: [
        words.length > 0
          ? `Loaded lexicon words: ${words.join(', ')}.`
          : 'Uses fused/lexicon.lp or room lexicon.lp definitions together with fused/barrier.lp.',
        nativeRun?.barrierUsed
          ? 'fused/barrier.lp prepended and verified natively.'
          : 'Barrier prelude attaches automatically during gol_brain execution.',
      ],
    },
    {
      id: 'step-passes',
      title: '4. Multi-Pass Fixed-Point Clingo (gol_brain <-> object_dsl)',
      meta:
        tracePasses.length > 0
          ? `${tracePasses.length} pass${tracePasses.length === 1 ? '' : 'es'} · ${nativeRun?.status ?? ''}`
          : nativeRun?.status ?? 'GOL_TRACE',
      summary:
        'Runs Clingo over scene facts in fixed-point rounds until object_dsl requests settle or hit cycle detection (settled | oscillates | pass limit).',
      bullets: [],
      hasTraceSubsteps: true,
    },
    {
      id: 'step-diff',
      title: '5. Render Verification & Scene Diff (verify_rendered / diff_rendered)',
      meta: verification
        ? `${verification.passedCount}/${verification.totalCount} (${verification.meanAccuracy.toFixed(0)}%)`
        : `${task.train.length} demos`,
      summary:
        'Compares rendered output grids and object-graph deltas against d0_out..dN_out using native Handler.verify_rendered and graph_diff.',
      bullets: [
        nativeRun?.solverVersion
          ? `Executed via ${nativeRun.solverVersion} in ${nativeRun.solveTimeMs}ms.`
          : 'Deterministic verification via Python Clingo + Handler.verify_rendered.',
        'Collects missing, extra, and changed objects via diff_rendered on partial passes.',
      ],
    },
    {
      id: 'step-test',
      title: '6. Test Transduction & Air-Gap .lp Repair',
      meta: iterations.length > 0 ? `${iterations.length} round(s)` : `t0..t${Math.max(0, task.test.length - 1)}`,
      summary:
        'Transduces test inputs t0_in..tK_in with the settled .lp program and feeds diff_rendered diagnostics to Gemini when synthesizing new .lp rules.',
      bullets: [
        'Populates Test Attempt 1 and Attempt 2 directly from native gol_brain output.',
        'Gemini synthesis rounds output pure Clingo .lp rules verified end-to-end by r7.',
      ],
    },
  ];

  return (
    <div className="p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
          <GitBranch className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          Solution Algorithm
        </h3>
        {anyExpanded ? (
          <button
            type="button"
            onClick={() => setExpandedIds({})}
            className="text-[11px] font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
          >
            Collapse all
          </button>
        ) : (
          <span className="text-[11px] text-slate-400">Click step to expand</span>
        )}
      </div>

      <div className="mt-2.5 divide-y divide-slate-200 rounded-md border border-slate-200 bg-slate-50/70">
        {steps.map((step) => {
          const isOpen = Boolean(expandedIds[step.id]);
          return (
            <div key={step.id}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggle(step.id)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-100/80"
              >
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-slate-800">
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                  )}
                  <span className="truncate">{step.title}</span>
                </span>
                <span className="font-mono text-[11px] tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                  {step.meta}
                </span>
              </button>

              {isOpen && (
                <div className="space-y-2 border-t border-slate-200 bg-white px-3 py-2.5 text-[11px] leading-relaxed text-slate-600">
                  <p className="text-slate-700">{step.summary}</p>

                  {step.bullets.length > 0 && (
                    <ul className="list-disc space-y-1 pl-4">
                      {step.bullets.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  )}

                  {step.hasTraceSubsteps && (
                    <div className="mt-2 divide-y divide-slate-200 rounded border border-slate-200 bg-slate-50">
                      {tracePasses.length === 0 ? (
                        <div className="px-3 py-2 text-[11px] text-slate-500">
                          Click Run Native Clingo to inspect fixed-point GOL_TRACE passes.
                        </div>
                      ) : (
                        tracePasses.slice(0, 16).map((p, idx) => {
                          const pId = `trace-${idx}`;
                          const pOpen = Boolean(expandedIds[pId]);
                          return (
                            <div key={pId}>
                              <button
                                type="button"
                                aria-expanded={pOpen}
                                onClick={() => toggle(pId)}
                                className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                              >
                                <span className="flex items-center gap-1.5">
                                  {pOpen ? (
                                    <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                                  ) : (
                                    <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                                  )}
                                  <span>
                                    Pass {p.passIndex}
                                    {p.gridKey ? ` (${p.gridKey})` : ''}
                                  </span>
                                </span>
                                <span className="font-mono tabular-nums text-slate-500">
                                  {p.requests.length} req · {p.made.length} made
                                </span>
                              </button>
                              {pOpen && (
                                <pre className="max-h-36 overflow-auto border-t border-slate-200 bg-white px-3 py-2 font-mono text-[10px] text-slate-700">
                                  {JSON.stringify({ requests: p.requests, made: p.made }, null, 2)}
                                </pre>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
