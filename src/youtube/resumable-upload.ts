import type { FileHandle } from 'node:fs/promises';
import type { Auth } from 'googleapis';

const CHUNK_BYTES = 16 * 1024 * 1024; // Google requires a multiple of 256 KiB
const MAX_CONSECUTIVE_FAILURES = 5;

type UploadOptions = {
  auth: Auth.OAuth2Client;
  url: string;
  metadata: object;
  file: FileHandle;
  signal?: AbortSignal;
  chunkBytes?: number;
  retryDelayMs?: number;
};

const isRetryable = (status?: number) =>
  status === undefined || status === 408 || status === 429 || status >= 500;

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(new Error('Upload aborted.')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
}

/**
 * Google's resumable upload protocol. googleapis only sends one multipart request, which has to
 * start over after a dropped connection. Interrupted chunks resume inside the same upload session,
 * so a retry here cannot create a second video.
 */
export async function resumableUpload(options: UploadOptions): Promise<any> {
  const { auth, url, metadata, file, signal, chunkBytes = CHUNK_BYTES, retryDelayMs = 1000 } = options;
  const { size } = await file.stat();
  if (size === 0) throw new Error('The video file is empty.');
  signal?.throwIfAborted();

  const session = await auth.request({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': 'application/octet-stream'
    },
    data: metadata,
    signal,
    retry: false
  } as any);
  const location = new Headers(session.headers as any).get('location');
  if (!location) throw new Error('YouTube did not return an upload session.');

  let offset = 0;
  let failures = 0;
  let askStatus = false;
  for (;;) {
    signal?.throwIfAborted();
    try {
      let data: Buffer | undefined;
      let contentRange = `bytes */${size}`;
      if (!askStatus && offset < size) {
        const buffer = Buffer.alloc(Math.min(chunkBytes, size - offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        if (bytesRead === 0) throw new FileChangedError();
        data = buffer.subarray(0, bytesRead);
        contentRange = `bytes ${offset}-${offset + bytesRead - 1}/${size}`;
      }
      const response = await auth.request({
        url: location,
        method: 'PUT',
        headers: { 'Content-Range': contentRange, 'Content-Length': String(data?.length ?? 0) },
        data,
        signal,
        retry: false,
        responseType: 'json',
        validateStatus: (status: number) => status === 200 || status === 201 || status === 308
      } as any);
      if (response.status !== 308) return response.data;

      // 308 means incomplete. Range is absent when nothing has been stored yet.
      const range = new Headers(response.headers as any).get('range');
      const stored = range ? Number(range.split('-')[1]) + 1 : 0;
      if (!Number.isFinite(stored)) throw new Error('YouTube returned an unreadable upload position.');
      if (stored > offset) failures = 0;
      else if (!askStatus && ++failures >= MAX_CONSECUTIVE_FAILURES) {
        throw new FatalUploadError('YouTube stopped accepting data.');
      }
      offset = stored;
      askStatus = false;
    } catch (error: any) {
      const status = error?.response?.status;
      if (signal?.aborted || error instanceof FatalUploadError || !isRetryable(status) ||
          ++failures >= MAX_CONSECUTIVE_FAILURES) throw error;
      await wait(retryDelayMs * 2 ** (failures - 1), signal);
      askStatus = true;
    }
  }
}

class FatalUploadError extends Error {}
class FileChangedError extends FatalUploadError {
  constructor() { super('The video file changed while it was being uploaded.'); }
}
