export interface BatchQueueOptions<T, R> {
  items: T[];
  concurrency: number;
  signal?: AbortSignal;
  worker: (item: T, signal: AbortSignal) => Promise<R>;
  onItemStart?: (item: T) => void;
  onItemSuccess?: (item: T, result: R) => void;
  onItemError?: (item: T, error: Error) => { abortAll?: boolean } | void;
}

export interface BatchQueueSummary {
  total: number;
  succeeded: number;
  failed: number;
  aborted: boolean;
}

export async function runConcurrentBatch<T, R>(
  options: BatchQueueOptions<T, R>
): Promise<BatchQueueSummary> {
  const { items, signal, worker, onItemStart, onItemSuccess, onItemError } = options;
  const concurrency = Math.max(1, Math.min(6, Math.floor(options.concurrency || 1)));

  let cursor = 0;
  let succeeded = 0;
  let failed = 0;
  let fatalStop = false;
  const internalController = new AbortController();

  const onExternalAbort = () => internalController.abort();
  if (signal) {
    if (signal.aborted) {
      internalController.abort();
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const runWorker = async () => {
    while (!fatalStop && !internalController.signal.aborted) {
      const idx = cursor++;
      if (idx >= items.length) return;
      const item = items[idx];

      onItemStart?.(item);
      try {
        const result = await worker(item, internalController.signal);
        if (internalController.signal.aborted) return;
        succeeded++;
        onItemSuccess?.(item, result);
      } catch (err) {
        if (internalController.signal.aborted) return;
        const errorObj = err instanceof Error ? err : new Error(String(err));
        failed++;
        const action = onItemError?.(item, errorObj);
        if (action?.abortAll) {
          fatalStop = true;
          internalController.abort();
          return;
        }
      }
    }
  };

  try {
    const workerCount = Math.min(concurrency, Math.max(1, items.length));
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }

  return {
    total: items.length,
    succeeded,
    failed,
    aborted: internalController.signal.aborted,
  };
}
