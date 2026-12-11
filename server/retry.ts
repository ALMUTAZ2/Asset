/**
 * Shared retry utility for transient network failures, timeouts, and 429/5xx responses.
 */

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
}

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

export function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: string; code?: string; cause?: { code?: string }; message?: string };
  if (anyErr.name === 'AbortError' || anyErr.name === 'TimeoutError') return true;
  if (anyErr.code && RETRYABLE_ERROR_CODES.has(anyErr.code)) return true;
  if (anyErr.cause?.code && RETRYABLE_ERROR_CODES.has(anyErr.cause.code)) return true;
  const msg = (anyErr.message || '').toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up')
  );
}

function computeDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
  const jitter = Math.floor(Math.random() * Math.min(300, exp * 0.3));
  return exp + jitter;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit | (() => RequestInit) = {},
  options: RetryOptions = {}
): Promise<Response> {
  const retries = options.retries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 600;
  const maxDelayMs = options.maxDelayMs ?? 6000;
  const timeoutMs = options.timeoutMs ?? 30000;

  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Request timeout after ${timeoutMs}ms`)), timeoutMs);

    try {
      const resolvedInit = typeof init === 'function' ? init() : init;
      const res = await fetch(url, {
        ...resolvedInit,
        signal: resolvedInit.signal ?? controller.signal,
      });
      clearTimeout(timer);

      if (RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < retries) {
        const retryAfterHeader = res.headers.get('retry-after');
        const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(maxDelayMs, retryAfterSec * 1000)
            : computeDelay(attempt, baseDelayMs, maxDelayMs);
        options.onRetry?.(attempt + 1, new Error(`HTTP ${res.status}`), delayMs);
        await sleep(delayMs);
        continue;
      }

      return res;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < retries && isRetryableError(err)) {
        const delayMs = computeDelay(attempt, baseDelayMs, maxDelayMs);
        options.onRetry?.(attempt + 1, err, delayMs);
        await sleep(delayMs);
        continue;
      }
      throw err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('فشل الاتصال بالخادم بعد عدة محاولات');
}
