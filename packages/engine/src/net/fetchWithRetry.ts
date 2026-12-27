export interface FetchWithRetryOptions extends RequestInit {
  /** Number of retry attempts after the initial request (default: 2). */
  retries?: number;
  /** Base exponential backoff delay in milliseconds (default: 80). */
  baseDelayMs?: number;
  /** Optional abort signal; aborts both in-flight fetches and backoff delays. */
  signal?: AbortSignal;
  /** Optional Fetch Priority API hint ('high' | 'low' | 'auto'). */
  priority?: 'high' | 'low' | 'auto';
}

export function createAbortError(message = 'The operation was aborted.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message === 'The operation was aborted.')
  );
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/**
 * Fetch wrapper with exponential backoff retries for transient network errors
 * and 5xx / 408 / 429 HTTP responses. Never retries 4xx client errors (e.g. 404)
 * and honors AbortSignal immediately across both fetches and retry delays.
 */
export async function fetchWithRetry(
  url: string,
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const { retries = 2, baseDelayMs = 80, signal, priority, ...fetchInit } = options;
  const reqInit: RequestInit & { priority?: 'high' | 'low' | 'auto' } = {
    ...fetchInit,
    signal,
    ...(priority ? { priority } : {}),
  };
  const maxRetries = Math.max(0, retries);

  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    try {
      const resp = await fetch(url, reqInit);
      if (resp.ok || !isRetryableStatus(resp.status) || attempt === maxRetries) {
        return resp;
      }
      // Retryable 5xx / 408 / 429: cancel body before waiting to release socket
      try {
        await resp.body?.cancel();
      } catch {
        // ignore body cancel error
      }
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }
      lastError = err;
      if (attempt === maxRetries) {
        throw err;
      }
    }

    const delayMs = baseDelayMs * Math.pow(2, attempt);
    await sleepAbortable(delayMs, signal);
  }

  throw lastError ?? new Error(`Failed to fetch ${url}`);
}
