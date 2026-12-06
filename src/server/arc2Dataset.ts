import { parseArcTaskJson } from '../arc/engine';
import { ArcTask } from '../arc/types';

export type Arc2Split = 'evaluation' | 'training';

const ARC2_RAW_BASE = 'https://raw.githubusercontent.com/arcprize/ARC-AGI-2/main/data';

const indexCache = new Map<Arc2Split, string[]>();
const taskCache = new Map<string, ArcTask>();

export function parseArc2IndexText(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[a-f0-9]+$/i.test(line));
}

async function fetchTextWithTimeout(url: string, timeoutMs = 15000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function getArc2SplitIndex(split: Arc2Split): Promise<string[]> {
  const cached = indexCache.get(split);
  if (cached) return cached;

  const text = await fetchTextWithTimeout(`${ARC2_RAW_BASE}/${split}.txt`);
  const ids = parseArc2IndexText(text);
  if (ids.length === 0) {
    throw new Error(`No ARC-AGI-2 task IDs found in ${split}.txt.`);
  }
  indexCache.set(split, ids);
  return ids;
}

export async function loadArc2DatasetTasks(options: {
  split: Arc2Split;
  offset?: number;
  limit?: number;
  concurrency?: number;
}): Promise<{
  split: Arc2Split;
  totalAvailable: number;
  offset: number;
  tasks: ArcTask[];
}> {
  const split = options.split;
  const allIds = await getArc2SplitIndex(split);
  const offset = Math.max(0, Math.min(allIds.length, options.offset ?? 0));
  const defaultLimit = split === 'evaluation' ? allIds.length : 100;
  const limit = Math.max(1, Math.min(allIds.length - offset, options.limit ?? defaultLimit));
  const targetIds = allIds.slice(offset, offset + limit);

  const source = split === 'evaluation' ? 'arc2_eval' : 'arc2_train';
  const category = split === 'evaluation' ? 'ARC-AGI-2 Evaluation' : 'ARC-AGI-2 Training';
  const results = new Array<ArcTask | null>(targetIds.length).fill(null);

  let cursor = 0;
  const workerCount = Math.min(options.concurrency ?? 16, targetIds.length);

  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < targetIds.length) {
      const idx = cursor++;
      const id = targetIds[idx];
      const cacheKey = `${split}:${id}`;
      const cachedTask = taskCache.get(cacheKey);
      if (cachedTask) {
        results[idx] = cachedTask;
        continue;
      }

      const rawJson = await fetchTextWithTimeout(`${ARC2_RAW_BASE}/${split}/${id}.json`);
      const parsed = parseArcTaskJson(rawJson, id, source);
      if (parsed.length > 0) {
        const normalized: ArcTask = {
          ...parsed[0],
          id,
          title: `ARC-2 ${id}`,
          category,
          source,
        };
        taskCache.set(cacheKey, normalized);
        results[idx] = normalized;
      }
    }
  });

  await Promise.all(workers);

  return {
    split,
    totalAvailable: allIds.length,
    offset,
    tasks: results.filter((t): t is ArcTask => t !== null),
  };
}

export async function loadArc2TaskById(rawTaskId: string): Promise<{
  split: Arc2Split;
  task: ArcTask;
}> {
  const id = rawTaskId.trim().toLowerCase();
  if (!/^[a-f0-9]{6,16}$/.test(id)) {
    throw Object.assign(new Error('Task ID must be an alphanumeric hex ARC-AGI-2 identifier.'), {
      statusCode: 400,
    });
  }

  for (const split of ['evaluation', 'training'] as const) {
    const cacheKey = `${split}:${id}`;
    const cached = taskCache.get(cacheKey);
    if (cached) {
      return { split, task: cached };
    }
  }

  for (const split of ['evaluation', 'training'] as const) {
    try {
      const rawJson = await fetchTextWithTimeout(`${ARC2_RAW_BASE}/${split}/${id}.json`, 12000);
      const source = split === 'evaluation' ? 'arc2_eval' : 'arc2_train';
      const category = split === 'evaluation' ? 'ARC-AGI-2 Evaluation' : 'ARC-AGI-2 Training';
      const parsed = parseArcTaskJson(rawJson, id, source);
      if (parsed.length > 0) {
        const normalized: ArcTask = {
          ...parsed[0],
          id,
          title: `ARC-2 ${id}`,
          category,
          source,
        };
        taskCache.set(`${split}:${id}`, normalized);
        return { split, task: normalized };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('HTTP 404')) {
        throw err;
      }
    }
  }

  throw Object.assign(
    new Error(`ARC-AGI-2 task "${id}" was not found in evaluation or training splits.`),
    { statusCode: 404 }
  );
}
