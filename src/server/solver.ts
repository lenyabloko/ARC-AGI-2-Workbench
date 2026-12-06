import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  ArcTask,
  NativeProgramVariantKind,
  NativeRunReport,
  SynthesisIteration,
  SynthesisResponse,
} from '../arc/types';
import {
  inspectNativeSceneBundle,
  inspectNativeSceneGraph,
  isNativeR7Available,
  runNativeClingoTask,
} from './nativeRunner';
import {
  abortableSleep,
  isRateLimitError,
  isTransientServerError,
  parseRetryAfterMs,
  sharedGeminiRateLimiter,
} from './rateLimiter';
import {
  loadNativeTaskCatalogAndProgram,
  REPO_WORKSPACE_DIR,
  resolveNativeRepoPaths,
} from './repoArchive';

const MODEL_NAME = 'gemini-4-hydrogen';

export interface RepoContextSnippet {
  path: string;
  content: string;
}

async function loadNativePreludeSnippets(repoRoot: string): Promise<{
  barrierSnippet: string;
  lexiconSnippet: string;
}> {
  const paths = await resolveNativeRepoPaths(repoRoot);
  if (!paths) {
    return { barrierSnippet: '', lexiconSnippet: '' };
  }
  const barrierRaw = await fs
    .readFile(path.join(paths.fusedDir, 'barrier.lp'), 'utf8')
    .catch(() => '');
  const lexiconRaw = await fs
    .readFile(path.join(paths.fusedDir, 'lexicon.lp'), 'utf8')
    .catch(() => '');
  return {
    barrierSnippet: barrierRaw.slice(0, 6000),
    lexiconSnippet: lexiconRaw.slice(0, 6000),
  };
}

function formatRepoContextBlock(repoContext?: RepoContextSnippet[]): string {
  if (!repoContext || repoContext.length === 0) return '';
  let budget = 8000;
  const sections: string[] = [];
  for (const item of repoContext) {
    if (budget <= 0) break;
    const trimmed = item.content.slice(0, Math.min(item.content.length, budget));
    budget -= trimmed.length;
    sections.push(`--- File: ${item.path} ---\n${trimmed}`);
  }
  return `\nPinned Repository Context:\n${sections.join('\n\n')}\n`;
}

interface GeminiLpSynthesisOutput {
  hypothesis: string;
  observations: string[];
  lpCode: string;
}

const lpSynthesisSchema = {
  type: Type.OBJECT,
  properties: {
    hypothesis: {
      type: Type.STRING,
      description: 'Concise declarative description of the inferred r7 object/scene transformation rule.',
    },
    observations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Key ARCGraph_v2 node/edge/token invariants observed behind the air gap.',
    },
    lpCode: {
      type: Type.STRING,
      description:
        'Complete native r7 Potassco Clingo .lp program (optionally starting with "% words: ..." header) using barrier.lp and gol_handler.facts predicates.',
    },
  },
  required: ['hypothesis', 'observations', 'lpCode'],
};

function resolveThinkingLevel(level?: 'LOW' | 'MEDIUM' | 'HIGH'): ThinkingLevel {
  if (level === 'LOW') return ThinkingLevel.LOW;
  if (level === 'MEDIUM') return ThinkingLevel.MEDIUM;
  return ThinkingLevel.HIGH;
}

async function buildInitialLpPrompt(options: {
  task: ArcTask;
  abstraction: string;
  userHint?: string;
  repoContext?: RepoContextSnippet[];
  repoRoot: string;
}): Promise<string> {
  const { barrierSnippet, lexiconSnippet } = await loadNativePreludeSnippets(options.repoRoot);
  const trainFacts: string[] = [];

  const gridKeys: string[] = [];
  for (let i = 0; i < options.task.train.length; i++) {
    gridKeys.push(`d${i}_in`);
    if (options.task.train[i].output) gridKeys.push(`d${i}_out`);
  }
  if (options.task.test.length > 0) gridKeys.push('t0_in');

  const bundle = await inspectNativeSceneBundle({
    task: options.task,
    gridKeys,
    abstraction: options.abstraction,
    repoRoot: options.repoRoot,
  }).catch(() => null);

  for (let i = 0; i < options.task.train.length; i++) {
    const scIn = bundle?.scenes[`d${i}_in`];
    const scOut = bundle?.scenes[`d${i}_out`];
    if (scIn) {
      trainFacts.push(
        `=== Demo d${i}_in (${scIn.rows}x${scIn.cols}, delta=${scIn.delta || 'none'}) ===\n${scIn.aspFacts.slice(0, 4500)}\n` +
          (scOut ? `=== Demo d${i}_out (${scOut.rows}x${scOut.cols}) ===\n${scOut.aspFacts.slice(0, 4500)}` : '')
      );
    }
  }

  const scTest = bundle?.scenes['t0_in'];
  const testFacts = scTest
    ? `=== Test t0_in (${scTest.rows}x${scTest.cols}) ===\n${scTest.aspFacts.slice(0, 3500)}`
    : '';

  const hintBlock = options.userHint?.trim() ? `\nResearcher Hint:\n${options.userHint.trim()}\n` : '';
  const repoBlock = formatRepoContextBlock(options.repoContext);

  const usesSelectiveAttention = barrierSnippet.includes('selective_attention');
  const attentionInstruction = usesSelectiveAttention
    ? '1. Start the program with "selective_attention." on its own line (do NOT write legacy read(...) declarations — gol_brain.attention derives attended facts and scene relations automatically from the rules and loaded "% words: ...").'
    : '1. If helpful, start with "% words: word_a, word_b" to load shared lexicon definitions via gol_handler.with_words.';

  return `You are synthesizing a native r7 Potassco Clingo (.lp) Answer Set Program behind the ARCGraph_v2 air gap.
DO NOT write JavaScript. Write pure declarative Clingo (.lp) rules executed natively by gol_brain.py + object_dsl.py + fused/barrier.lp.

Task ID: ${options.task.id}
Selected MDL Abstraction (choose.py): ${options.abstraction}
${hintBlock}${repoBlock}
--- fused/barrier.lp (excerpt) ---
${barrierSnippet || '% (barrier.lp automatically prepended by gol_brain)'}

--- fused/lexicon.lp (excerpt; request shared words via "% words: w1, w2" header) ---
${lexiconSnippet || '% (use "% words: ..." to import shared lexicon words)'}

--- Air-Gap Scene Facts (gol_handler.facts) ---
${trainFacts.join('\n\n')}

${testFacts}

Requirements:
${attentionInstruction}
2. If helpful, include "% words: word_a, word_b" to load shared lexicon definitions via gol_handler.with_words.
3. Express rules declaratively over native air-gap scene facts (thing/part/colour/size/extent/holes/touches_frame/relations/request operations) compatible with barrier.lp and object_dsl.py multi-pass fixed-point evaluation.
4. Return clean Clingo .lp syntax without markdown code fences inside the lpCode JSON field.`;
}

function buildRefinementLpPrompt(options: {
  task: ArcTask;
  abstraction: string;
  previous: SynthesisIteration;
  userHint?: string;
}): string {
  const nativeRun = options.previous.nativeRun;
  const diagLines = options.previous.verification.pairs.map((pair) => {
    const diff = nativeRun?.diffByPair?.[pair.index];
    if (pair.passed) {
      return `d${pair.index}: PASS (exact match)`;
    }
    const diffSummary = diff
      ? `diff_rendered same=${diff.same} summary=${diff.summary || ''} missing=${JSON.stringify(
          diff.missing?.slice(0, 8) ?? []
        )} extra=${JSON.stringify(diff.extra?.slice(0, 8) ?? [])} changed=${JSON.stringify(
          diff.changed?.slice(0, 8) ?? []
        )}`
      : `accuracy=${pair.cellAccuracy}%, diffs=${pair.diffCoords.length}`;
    return `d${pair.index}: FAIL (${pair.error ? `error: ${pair.error}; ` : ''}${diffSummary})`;
  });

  const traceSummary = (nativeRun?.tracePasses ?? [])
    .slice(0, 8)
    .map(
      (p) =>
        `  pass ${p.passIndex} (${p.gridKey ?? 'task'}): ${p.requests.length} request(s), ${p.made.length} made`
    )
    .join('\n');

  return `Your previous native r7 Clingo (.lp) attempt (Round ${options.previous.round}) did not pass all demonstrations on abstraction "${options.abstraction}".
${options.userHint?.trim() ? `\nResearcher Hint: ${options.userHint.trim()}\n` : ''}
Previous Hypothesis:
${options.previous.hypothesis}

Previous .lp Program:
\`\`\`prolog
${options.previous.code}
\`\`\`

Native r7 Status: ${nativeRun?.status ?? 'error'}
Demonstration Diagnostics:
${diagLines.join('\n')}

GOL_TRACE Fixed-Point Passes:
${traceSummary || '  (no trace passes recorded)'}

Revise the declarative Clingo .lp program to eliminate the diff_rendered mismatches and runtime errors while staying strictly inside the r7 air-gap ontology.`;
}

async function callGeminiLpWithRetry(
  ai: GoogleGenAI,
  prompt: string,
  thinkingLevel: ThinkingLevel,
  signal?: AbortSignal,
  retries = 4
): Promise<GeminiLpSynthesisOutput> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Synthesis aborted by caller.', 'AbortError');
    }
    try {
      const response = await sharedGeminiRateLimiter.schedule(signal, () =>
        ai.models.generateContent({
          model: MODEL_NAME,
          contents: prompt,
          config: {
            systemInstruction:
              'You are an expert r7 ARCGraph_v2 + Potassco Clingo ASP researcher. Output ONLY valid JSON matching the schema, containing pure native Clingo .lp rules—never JavaScript.',
            responseMimeType: 'application/json',
            responseSchema: lpSynthesisSchema,
            thinkingConfig: { thinkingLevel },
          },
        })
      );

      sharedGeminiRateLimiter.notifySuccess();
      const raw = (response.text ?? '{}').trim();
      const parsed = JSON.parse(raw) as Partial<GeminiLpSynthesisOutput>;
      const cleanLp = (parsed.lpCode ?? '')
        .replace(/^```(?:prolog|asp|clingo|lp)?\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();

      return {
        hypothesis: typeof parsed.hypothesis === 'string' ? parsed.hypothesis : 'Synthesized r7 Clingo .lp rule.',
        observations: Array.isArray(parsed.observations)
          ? parsed.observations.filter((o): o is string => typeof o === 'string')
          : [],
        lpCode: cleanLp,
      };
    } catch (err: unknown) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      lastError = err;
      const rateLimited = isRateLimitError(err);
      const transient = isTransientServerError(err);

      if (rateLimited) {
        const waitMs = sharedGeminiRateLimiter.notifyRateLimit(parseRetryAfterMs(err));
        if (attempt < retries) {
          await abortableSleep(Math.min(waitMs, 500), signal);
          continue;
        }
        throw Object.assign(
          new Error(
            'Gemini API rate limit reached after cooldown retries. Wait briefly or reduce Workers to 1.'
          ),
          { statusCode: 429, retryAfterMs: Math.max(15_000, waitMs) }
        );
      }

      if (transient && attempt < retries) {
        await abortableSleep(1500 * Math.pow(2, attempt), signal);
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

export async function runProgramSynthesisLoop(options: {
  task: ArcTask;
  maxRounds?: number;
  userHint?: string;
  abstraction?: string;
  variant?: NativeProgramVariantKind;
  lpCode?: string;
  lexiconCode?: string;
  repoContext?: RepoContextSnippet[];
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  repoRoot?: string;
  signal?: AbortSignal;
}): Promise<SynthesisResponse> {
  const repoRoot = options.repoRoot ?? REPO_WORKSPACE_DIR;
  const maxRounds = Math.max(1, Math.min(4, options.maxRounds ?? 3));

  const hasR7 = await isNativeR7Available(repoRoot);
  if (!hasR7) {
    throw Object.assign(
      new Error(
        'Native r7 runtime not yet synced. Open Drive Library -> Follow arc_backup/arc_extended_arga/docs (or Import -> Upload .tar.gz) to ingest repository_work*.tar.gz.'
      ),
      { statusCode: 400 }
    );
  }

  // Step 1: Check native r7 store / catalog program first (0 Gemini API calls)
  const catalogEntry = await loadNativeTaskCatalogAndProgram(repoRoot, options.task.id);
  const chosenVariant =
    catalogEntry?.variants.find((v) => v.variant === (options.variant ?? 'fused')) ??
    catalogEntry?.variants[0];

  const seedLp = options.lpCode?.trim() || chosenVariant?.programCode || '';
  const seedLexicon = options.lexiconCode ?? chosenVariant?.lexiconCode;
  const effectiveAbstraction =
    options.abstraction && options.abstraction !== 'auto'
      ? options.abstraction
      : chosenVariant?.abstraction || catalogEntry?.abstraction || 'auto';

  if (seedLp) {
    const t0 = Date.now();
    try {
      const nativeRes = await runNativeClingoTask({
        task: options.task,
        lpCode: seedLp,
        lexiconCode: seedLexicon,
        variant: chosenVariant?.variant ?? options.variant ?? 'fused',
        abstraction: effectiveAbstraction,
        repoRoot,
      });

      if (nativeRes.report.allPassed) {
        const iteration: SynthesisIteration = {
          round: 1,
          hypothesis: `Native r7 Clingo (${nativeRes.abstraction}, ${nativeRes.variant}) settled 100% across all demonstrations.`,
          observations: [
            `Abstraction: ${nativeRes.abstraction} · Solver: ${nativeRes.solverVersion}`,
            `Reads: ${nativeRes.reads.length > 0 ? nativeRes.reads.join(', ') : 'node attributes only'}`,
            `Passes: ${nativeRes.tracePasses.length} trace pass(es), status=${nativeRes.status}`,
          ],
          code: seedLp,
          verification: nativeRes.report,
          durationMs: Math.max(1, Date.now() - t0),
          nativeRun: nativeRes,
        };

        return {
          taskId: options.task.id,
          model: nativeRes.solverVersion,
          solverKind: 'native',
          usedRuleName: `${chosenVariant?.variant ?? 'native'} (${nativeRes.abstraction})`,
          usedEdgeRelations: nativeRes.reads,
          iterations: [iteration],
          bestCode: seedLp,
          bestHypothesis: iteration.hypothesis,
          allTrainPassed: true,
          attempt1Predictions: nativeRes.report.testPredictions,
          attempt2Predictions: nativeRes.report.testPredictions,
          nativeRun: nativeRes,
        };
      }
    } catch {
      // Continue to Gemini-assisted .lp synthesis if seed failed
    }
  }

  // Step 2: Gemini-assisted native r7 .lp synthesis behind the air gap
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw Object.assign(
      new Error(
        'No existing native r7 .lp program solved all training pairs, and GEMINI_API_KEY is not configured in Settings > Secrets for .lp rule synthesis.'
      ),
      { statusCode: 400 }
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const resolvedAbs = effectiveAbstraction === 'auto'
    ? (await inspectNativeSceneGraph({
        task: options.task,
        gridKey: 'd0_in',
        abstraction: 'auto',
        repoRoot,
      })
        .then((sc) => sc.abstraction)
        .catch(() => 'film'))
    : effectiveAbstraction;

  const thinkingLevel = resolveThinkingLevel(options.thinkingLevel);
  const iterations: SynthesisIteration[] = [];

  for (let round = 1; round <= maxRounds; round++) {
    if (options.signal?.aborted) {
      throw new DOMException('Synthesis aborted by caller.', 'AbortError');
    }

    const startMs = Date.now();
    const prompt =
      round === 1
        ? await buildInitialLpPrompt({
            task: options.task,
            abstraction: resolvedAbs,
            userHint: options.userHint,
            repoContext: options.repoContext,
            repoRoot,
          })
        : buildRefinementLpPrompt({
            task: options.task,
            abstraction: resolvedAbs,
            previous: iterations[iterations.length - 1],
            userHint: options.userHint,
          });

    const synthesized = await callGeminiLpWithRetry(ai, prompt, thinkingLevel, options.signal);
    let nativeRun: NativeRunReport;
    try {
      nativeRun = await runNativeClingoTask({
        task: options.task,
        lpCode: synthesized.lpCode,
        lexiconCode: seedLexicon,
        variant: options.variant ?? 'fused',
        abstraction: resolvedAbs,
        repoRoot,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      nativeRun = {
        ok: false,
        status: 'error',
        variant: options.variant ?? 'fused',
        abstraction: resolvedAbs,
        barrierUsed: true,
        report: {
          passedCount: 0,
          totalCount: options.task.train.length,
          allPassed: false,
          meanAccuracy: 0,
          pairs: options.task.train.map((p, i) => ({
            index: i,
            passed: false,
            dimensionMatch: false,
            exactMatch: false,
            cellAccuracy: 0,
            totalCells: (p.output?.length ?? 0) * (p.output?.[0]?.length ?? 0),
            matchingCells: 0,
            diffCoords: [],
            predicted: null,
            error: msg,
          })),
          testPredictions: options.task.test.map(() => null),
          codeError: msg,
        },
        tracePasses: [],
        sampleFacts: '',
        diffByPair: {},
        reads: [],
        words: [],
        solverVersion: 'clingo + r7 gol_brain',
        solveTimeMs: Date.now() - startMs,
      };
    }

    const iteration: SynthesisIteration = {
      round,
      hypothesis: synthesized.hypothesis,
      observations: synthesized.observations,
      code: synthesized.lpCode,
      verification: nativeRun.report,
      durationMs: Date.now() - startMs,
      nativeRun,
    };
    iterations.push(iteration);

    if (nativeRun.report.allPassed) {
      break;
    }
  }

  const ranked = [...iterations].sort((a, b) => {
    if (a.verification.allPassed !== b.verification.allPassed) {
      return a.verification.allPassed ? -1 : 1;
    }
    if (a.verification.passedCount !== b.verification.passedCount) {
      return b.verification.passedCount - a.verification.passedCount;
    }
    if (a.verification.meanAccuracy !== b.verification.meanAccuracy) {
      return b.verification.meanAccuracy - a.verification.meanAccuracy;
    }
    return b.round - a.round;
  });

  const best = ranked[0];
  const runnerUp = ranked.find(
    (iter) => iter.round !== best.round && iter.verification.testPredictions.some((p) => p !== null)
  );

  return {
    taskId: options.task.id,
    model: `${MODEL_NAME} -> r7 gol_brain`,
    solverKind: 'gemini',
    usedEdgeRelations: best.nativeRun?.reads ?? [],
    iterations,
    bestCode: best.code,
    bestHypothesis: best.hypothesis,
    allTrainPassed: best.verification.allPassed,
    attempt1Predictions: best.verification.testPredictions,
    attempt2Predictions: runnerUp ? runnerUp.verification.testPredictions : best.verification.testPredictions,
    nativeRun: best.nativeRun,
  };
}
