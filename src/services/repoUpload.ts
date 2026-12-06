import type { SyncedRepoPayload } from '../components/ImportModal';

const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB chunks stay well under Cloud Run 32 MB limit

export async function uploadArchiveChunked(
  file: File,
  onProgress?: (percent: number) => void
): Promise<SyncedRepoPayload> {
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));
  const uploadId = `u_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  let lastResponse: unknown = null;
  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const start = chunkIndex * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const slice = file.slice(start, end);

    const res = await fetch('/api/repo/upload-chunk', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Archive-Name': file.name,
        'X-Upload-Id': uploadId,
        'X-Chunk-Index': String(chunkIndex),
        'X-Total-Chunks': String(totalChunks),
      },
      body: slice,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Archive upload failed on chunk ${chunkIndex + 1} (${res.status}).`);
    }

    onProgress?.(Math.min(99, Math.round(((chunkIndex + 1) / totalChunks) * 99)));
    lastResponse = data;
  }

  onProgress?.(100);
  return lastResponse as SyncedRepoPayload;
}
