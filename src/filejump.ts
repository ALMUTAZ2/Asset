/**
 * Cloud Archive Client (Local Server Proxy).
 *
 * All cloud storage operations are routed through the local server (`/api/cloud/*`)
 * so that API keys and upstream endpoints are never exposed in the browser.
 * Includes automatic retry with exponential backoff for transient connection errors.
 */

export const FILEJUMP_DEFAULT_API_BASE = '';

export interface FilejumpConfig {
  apiBase: string;
  token: string;
}

export interface CloudStatusResult {
  configured: boolean;
  hasToken: boolean;
  tokenHint: string;
  baseFolder: string;
  connectedUser: string;
  firebaseAdminConfigured?: boolean;
}

export interface FilejumpUploadResult {
  id: number;
  name: string;
  url: string;
  mimeType: string;
  size: number;
  path?: string;
}

export interface FilejumpTestResult {
  ok: boolean;
  userId?: number | string;
  connectedUser?: string;
  error?: string;
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchLocalWithRetry(
  url: string,
  init: RequestInit = {},
  retries = 3,
  timeoutMs = 35000
): Promise<Response> {
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        ...init,
        signal: init.signal ?? controller.signal,
      });
      clearTimeout(timer);

      if (RETRYABLE_STATUSES.has(res.status) && attempt < retries) {
        const delay = Math.min(5000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
        await sleep(delay);
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        const delay = Math.min(5000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
        await sleep(delay);
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('تعذر الاتصال بالخادم المحلي');
}

async function parseJsonSafe(res: Response): Promise<any> {
  const text = await res.text().catch(() => '');
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { _raw: text.slice(0, 200) };
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('فشل قراءة الملف'));
    reader.readAsDataURL(blob);
  });
}

export async function cloudGetStatus(): Promise<CloudStatusResult> {
  const res = await fetchLocalWithRetry('/api/cloud/status', { method: 'GET' }, 2, 15000);
  if (!res.ok) {
    throw new Error(`تعذر قراءة حالة الاتصال السحابي (HTTP ${res.status})`);
  }
  return (await parseJsonSafe(res)) as CloudStatusResult;
}

export async function cloudSaveConfig(params: {
  token?: string;
  baseFolder?: string;
  apiBase?: string;
  connectedUser?: string;
}): Promise<CloudStatusResult & { ok: boolean }> {
  const res = await fetchLocalWithRetry(
    '/api/cloud/config',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    2,
    15000
  );
  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.error || `تعذر حفظ الإعدادات (HTTP ${res.status})`);
  }
  return data;
}

export async function fjTestConnection(cfg?: Partial<FilejumpConfig>): Promise<FilejumpTestResult> {
  try {
    const res = await fetchLocalWithRetry(
      '/api/cloud/test',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: (cfg?.token || '').trim() || undefined,
          apiBase: (cfg?.apiBase || '').trim() || undefined,
        }),
      },
      2,
      25000
    );
    const data = await parseJsonSafe(res);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      userId: data.userId,
      connectedUser: data.connectedUser,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'تعذر الاتصال بالخادم المحلي' };
  }
}

async function directUploadLargeFile(params: {
  fileName: string;
  dirSegments: string[];
  blob: Blob;
}): Promise<FilejumpUploadResult> {
  const prepRes = await fetchLocalWithRetry(
    '/api/cloud/prepare-upload',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dirSegments: params.dirSegments }),
    },
    2,
    30000
  );
  const prep = await parseJsonSafe(prepRes);
  if (!prepRes.ok || !prep?.uploadUrl || !prep?.token) {
    throw new Error(prep?.error || `تعذر تجهيز الرفع المباشر (HTTP ${prepRes.status})`);
  }

  const form = new FormData();
  form.append('file', params.blob, params.fileName);
  if (prep.folderId != null) form.append('folder_id', String(prep.folderId));

  const upRes = await fetchLocalWithRetry(
    String(prep.uploadUrl),
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${prep.token}`,
      },
      body: form,
    },
    2,
    180000
  );
  const data = await parseJsonSafe(upRes);
  if (!upRes.ok) {
    throw new Error(data?.message || `فشل رفع الملف (HTTP ${upRes.status})`);
  }
  const file = data?.data ?? data?.fileEntry ?? data;
  return {
    id: file?.id,
    name: file?.name ?? params.fileName,
    url: file?.url ?? '',
    mimeType: file?.mime_type ?? params.blob.type ?? '',
    size: file?.size ?? params.blob.size ?? 0,
    path: `fj:${file?.id}`,
  };
}

export async function cloudUploadViaServer(params: {
  fileName: string;
  dirSegments: string[];
  blob: Blob;
}): Promise<FilejumpUploadResult> {
  // Vercel serverless functions enforce a 4.5 MB body limit; use direct upload for >3 MB payloads
  if (params.blob.size > 3 * 1024 * 1024) {
    return directUploadLargeFile(params);
  }

  const dataBase64 = await blobToBase64(params.blob);
  const res = await fetchLocalWithRetry(
    '/api/cloud/upload',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: params.fileName,
        dirSegments: params.dirSegments,
        contentType: params.blob.type || 'application/octet-stream',
        dataBase64,
      }),
    },
    3,
    65000
  );
  if (res.status === 413) {
    return directUploadLargeFile(params);
  }
  const data = await parseJsonSafe(res);
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || `فشل رفع الملف عبر الخادم المحلي (HTTP ${res.status})`);
  }
  return {
    id: data.id,
    name: data.name ?? params.fileName,
    url: data.url ?? '',
    mimeType: data.mimeType ?? params.blob.type ?? '',
    size: data.size ?? params.blob.size ?? 0,
    path: data.path ?? `fj:${data.id}`,
  };
}

export async function fjGetDownloadUrl(id: number): Promise<string> {
  const res = await fetchLocalWithRetry(`/api/cloud/download/${id}`, { method: 'GET' }, 2, 20000);
  const data = await parseJsonSafe(res);
  if (!res.ok) throw new Error(data?.error || `تعذر جلب رابط التنزيل (HTTP ${res.status})`);
  return data?.url ?? '';
}

export async function fjDeleteFile(id: number): Promise<void> {
  const res = await fetchLocalWithRetry(`/api/cloud/file/${id}`, { method: 'DELETE' }, 2, 20000);
  if (!res.ok && res.status !== 404) {
    const data = await parseJsonSafe(res);
    throw new Error(data?.error || `تعذر حذف الملف (HTTP ${res.status})`);
  }
}
