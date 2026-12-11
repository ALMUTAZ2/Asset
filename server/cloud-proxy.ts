import { Router, type Request, type Response } from 'express';
import {
  DEFAULT_BASE_FOLDER,
  DEFAULT_CLOUD_API_BASE,
  maskToken,
  readServerConfig,
  writeServerConfig,
} from './config-store.js';
import { isFirebaseAdminConfigured } from './firebase-admin.js';
import { fetchWithRetry } from './retry.js';

const folderCache = new Map<string, number>();

function normalizeBase(apiBase?: string): string {
  const base = (apiBase || DEFAULT_CLOUD_API_BASE).trim().replace(/\/+$/, '');
  return base || DEFAULT_CLOUD_API_BASE;
}

function authHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/json',
  };
}

async function parseJsonSafe(res: globalThis.Response): Promise<Record<string, any>> {
  const text = await res.text().catch(() => '');
  try {
    return text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    return { _raw: text.slice(0, 200) };
  }
}

async function findExistingFolder(
  apiBase: string,
  token: string,
  name: string,
  parentId: number | null
): Promise<number | null> {
  try {
    const qs = parentId != null ? `perPage=100&parent_id=${parentId}` : 'perPage=100';
    const res = await fetchWithRetry(
      `${normalizeBase(apiBase)}/folders?${qs}`,
      () => ({ headers: authHeaders(token) }),
      { retries: 2, timeoutMs: 15000 }
    );
    if (!res.ok) return null;
    const data = await parseJsonSafe(res);
    const items = Array.isArray(data?.data) ? data.data : [];
    const match = items.find(
      (f: any) =>
        String(f?.name || '').trim() === name &&
        (f?.parent_id ?? null) === parentId
    );
    return typeof match?.id === 'number' ? match.id : null;
  } catch {
    return null;
  }
}

async function createRemoteFolder(
  apiBase: string,
  token: string,
  name: string,
  parentId: number | null
): Promise<number> {
  const existingId = await findExistingFolder(apiBase, token, name, parentId);
  if (existingId != null) return existingId;

  const body: Record<string, unknown> = { name };
  if (parentId != null) body.parent_id = parentId;

  const res = await fetchWithRetry(
    `${normalizeBase(apiBase)}/folders`,
    () => ({
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { retries: 3, timeoutMs: 25000 }
  );

  const data = await parseJsonSafe(res);
  if (!res.ok) {
    throw new Error(data?.message || `تعذر إنشاء المجلد (HTTP ${res.status})`);
  }
  const id = data?.data?.id ?? data?.folder?.id ?? data?.id;
  if (typeof id !== 'number') {
    throw new Error('استجابة إنشاء المجلد غير متوقعة');
  }
  return id;
}

async function ensureRemoteFolderPath(
  apiBase: string,
  token: string,
  segments: string[]
): Promise<number | null> {
  let parentId: number | null = null;
  const parts: string[] = [];

  for (const rawSeg of segments) {
    const seg = String(rawSeg || '').trim();
    if (!seg) continue;
    parts.push(seg);
    const cacheKey = `${normalizeBase(apiBase)}::${parts.join('/')}`;
    const cached = folderCache.get(cacheKey);
    if (typeof cached === 'number') {
      parentId = cached;
      continue;
    }
    const id = await createRemoteFolder(apiBase, token, seg, parentId);
    folderCache.set(cacheKey, id);
    parentId = id;
  }

  return parentId;
}

export function createCloudRouter(): Router {
  const router = Router();

  // Never return raw tokens or Firebase service account credentials to the browser.
  router.get('/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    const hasToken = Boolean(cfg.cloudToken);
    res.json({
      configured: hasToken,
      hasToken,
      tokenHint: maskToken(cfg.cloudToken || ''),
      baseFolder: cfg.baseFolder || DEFAULT_BASE_FOLDER,
      connectedUser: cfg.connectedUser || (hasToken ? 'Google & Microsoft Cloud' : ''),
      firebaseAdminConfigured: isFirebaseAdminConfigured(),
    });
  });

  router.post('/config', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = (req.body || {}) as Record<string, unknown>;
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const baseFolder =
      typeof body.baseFolder === 'string' && body.baseFolder.trim()
        ? body.baseFolder.trim()
        : undefined;
    const apiBase =
      typeof body.apiBase === 'string' && body.apiBase.trim()
        ? body.apiBase.trim()
        : undefined;
    const connectedUser =
      typeof body.connectedUser === 'string' ? body.connectedUser.trim() : undefined;

    if (baseFolder) {
      folderCache.clear();
    }

    const updated = writeServerConfig({
      ...(token ? { cloudToken: token } : {}),
      ...(baseFolder ? { baseFolder } : {}),
      ...(apiBase ? { cloudApiBase: apiBase } : {}),
      ...(connectedUser !== undefined ? { connectedUser } : {}),
    });

    const hasToken = Boolean(updated.cloudToken);
    res.json({
      ok: true,
      configured: hasToken,
      hasToken,
      tokenHint: maskToken(updated.cloudToken || ''),
      baseFolder: updated.baseFolder || DEFAULT_BASE_FOLDER,
      connectedUser: updated.connectedUser || '',
    });
  });

  router.post('/test', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    const body = (req.body || {}) as Record<string, unknown>;
    const overrideToken = typeof body.token === 'string' ? body.token.trim() : '';
    const token = overrideToken || cfg.cloudToken || '';
    const apiBase = normalizeBase(
      (typeof body.apiBase === 'string' ? body.apiBase : '') || cfg.cloudApiBase
    );

    if (!token) {
      res.status(400).json({ ok: false, error: 'لم يتم إدخال مفتاح الربط السحابي في الخادم المحلي' });
      return;
    }

    try {
      const upstream = await fetchWithRetry(
        `${apiBase}/files?perPage=1`,
        () => ({ headers: authHeaders(token) }),
        { retries: 3, timeoutMs: 20000 }
      );

      if (upstream.status === 401) {
        res.status(401).json({ ok: false, error: 'مفتاح الربط السحابي غير صالح (401)' });
        return;
      }
      if (!upstream.ok) {
        res.status(upstream.status).json({ ok: false, error: `خطأ من الخادم السحابي (HTTP ${upstream.status})` });
        return;
      }

      const data = await parseJsonSafe(upstream);
      const first = Array.isArray(data?.data) ? data.data[0] : undefined;
      const userLabel = first?.user_id ? `Cloud #${first.user_id}` : 'Google & Microsoft Cloud';

      if (overrideToken) {
        writeServerConfig({ cloudToken: overrideToken, connectedUser: userLabel });
      } else {
        writeServerConfig({ connectedUser: userLabel });
      }

      res.json({ ok: true, userId: first?.user_id, connectedUser: userLabel });
    } catch (err: any) {
      res.status(502).json({
        ok: false,
        error: err?.message || 'تعذر الاتصال بالخادم السحابي بعد عدة محاولات',
      });
    }
  });

  router.post('/prepare-upload', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    if (!cfg.cloudToken) {
      res.status(400).json({ error: 'لم يتم إعداد مفتاح الأرشفة السحابية.' });
      return;
    }
    const dirSegments = Array.isArray(req.body?.dirSegments) ? req.body.dirSegments : [];
    const apiBase = normalizeBase(cfg.cloudApiBase);
    try {
      const folderId = await ensureRemoteFolderPath(apiBase, cfg.cloudToken, dirSegments);
      res.json({
        ok: true,
        uploadUrl: `${apiBase}/files`,
        folderId,
        token: cfg.cloudToken,
      });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'تعذر تجهيز مسار الرفع السحابي' });
    }
  });

  router.post('/upload', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    const token = cfg.cloudToken || '';
    if (!token) {
      res.status(400).json({
        success: false,
        error: 'لم يتم إعداد مفتاح الأرشفة السحابية على الخادم المحلي بعد.',
      });
      return;
    }

    const body = (req.body || {}) as {
      fileName?: string;
      dirSegments?: string[];
      contentType?: string;
      dataBase64?: string;
    };

    const fileName = String(body.fileName || '').trim();
    const dataBase64 = String(body.dataBase64 || '').trim();
    const contentType = String(body.contentType || 'application/octet-stream').trim();
    const dirSegments = Array.isArray(body.dirSegments) ? body.dirSegments.map(String) : [];

    if (!fileName || !dataBase64) {
      res.status(400).json({ success: false, error: 'بيانات الملف أو اسمه غير مكتملة.' });
      return;
    }

    const apiBase = normalizeBase(cfg.cloudApiBase);

    try {
      const folderId = await ensureRemoteFolderPath(apiBase, token, dirSegments);
      const buffer = Buffer.from(dataBase64, 'base64');

      const upstream = await fetchWithRetry(
        `${apiBase}/files`,
        () => {
          const form = new FormData();
          const blob = new Blob([buffer], { type: contentType });
          form.append('file', blob, fileName);
          if (folderId != null) form.append('folder_id', String(folderId));
          return {
            method: 'POST',
            headers: authHeaders(token),
            body: form,
          };
        },
        { retries: 3, timeoutMs: 60000 }
      );

      const data = await parseJsonSafe(upstream);
      if (!upstream.ok) {
        res.status(upstream.status).json({
          success: false,
          error: data?.message || `فشل رفع الملف (HTTP ${upstream.status})`,
        });
        return;
      }

      const file = data?.data ?? data?.fileEntry ?? data;
      res.json({
        success: true,
        id: file?.id,
        name: file?.name ?? fileName,
        url: file?.url ?? '',
        mimeType: file?.mime_type ?? contentType,
        size: file?.size ?? buffer.length,
        path: `fj:${file?.id}`,
      });
    } catch (err: any) {
      res.status(502).json({
        success: false,
        error: err?.message || 'فشل رفع الملف عبر الخادم المحلي بعد عدة محاولات',
      });
    }
  });

  router.get('/download/:id', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    if (!cfg.cloudToken) {
      res.status(400).json({ error: 'لم يتم إعداد مفتاح الأرشفة السحابية على الخادم المحلي.' });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الملف غير صالح.' });
      return;
    }

    try {
      const upstream = await fetchWithRetry(
        `${normalizeBase(cfg.cloudApiBase)}/files/${id}/download`,
        () => ({ headers: authHeaders(cfg.cloudToken!) }),
        { retries: 3, timeoutMs: 25000 }
      );
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: `تعذر جلب رابط التنزيل (HTTP ${upstream.status})` });
        return;
      }
      const data = await parseJsonSafe(upstream);
      res.json({ url: data?.download_url ?? data?.url ?? '' });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'تعذر الاتصال بالخادم السحابي' });
    }
  });

  router.get('/stream/:id', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    if (!cfg.cloudToken) {
      res.status(400).send('لم يتم إعداد مفتاح الأرشفة السحابية على الخادم المحلي.');
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).send('معرف الملف غير صالح.');
      return;
    }

    const wantDownload = req.query.download === '1' || req.query.download === 'true';
    const rawName = typeof req.query.name === 'string' && req.query.name.trim() ? req.query.name.trim() : `file_${id}.pdf`;
    const safeFileName = rawName.replace(/["\r\n]/g, '_');

    try {
      const apiBase = normalizeBase(cfg.cloudApiBase);
      const metaRes = await fetchWithRetry(
        `${apiBase}/files/${id}/download`,
        () => ({ headers: authHeaders(cfg.cloudToken!) }),
        { retries: 2, timeoutMs: 25000 }
      );

      let fileRes: globalThis.Response | null = null;
      const metaCt = metaRes.headers.get('content-type') || '';
      if (metaRes.ok && metaCt.includes('application/json')) {
        const data = await parseJsonSafe(metaRes);
        const dlUrl = data?.download_url ?? data?.url ?? '';
        if (dlUrl) {
          fileRes = await fetchWithRetry(dlUrl, () => ({ headers: authHeaders(cfg.cloudToken!) }), {
            retries: 2,
            timeoutMs: 60000,
          });
          if (!fileRes.ok) {
            fileRes = await fetchWithRetry(dlUrl, () => ({}), { retries: 1, timeoutMs: 60000 });
          }
        }
      } else if (metaRes.ok) {
        fileRes = metaRes;
      }

      if (!fileRes || !fileRes.ok) {
        const status = fileRes?.status || metaRes.status || 502;
        res.status(status).send(`تعذر جلب الملف من التخزين السحابي (HTTP ${status})`);
        return;
      }

      const contentType = fileRes.headers.get('content-type') || (safeFileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Content-Disposition',
        `${wantDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(safeFileName)}`
      );
      const buf = Buffer.from(await fileRes.arrayBuffer());
      res.send(buf);
    } catch (err: any) {
      res.status(502).send(err?.message || 'تعذر جلب الملف من التخزين السحابي');
    }
  });

  router.delete('/file/:id', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = readServerConfig();
    if (!cfg.cloudToken) {
      res.status(400).json({ error: 'لم يتم إعداد مفتاح الأرشفة السحابية على الخادم المحلي.' });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'معرف الملف غير صالح.' });
      return;
    }

    try {
      const upstream = await fetchWithRetry(
        `${normalizeBase(cfg.cloudApiBase)}/files/${id}`,
        () => ({ method: 'DELETE', headers: authHeaders(cfg.cloudToken!) }),
        { retries: 3, timeoutMs: 25000 }
      );
      if (!upstream.ok && upstream.status !== 404) {
        res.status(upstream.status).json({ error: `تعذر حذف الملف (HTTP ${upstream.status})` });
        return;
      }
      res.json({ ok: true });
    } catch (err: any) {
      res.status(502).json({ error: err?.message || 'تعذر الاتصال بالخادم السحابي' });
    }
  });

  return router;
}
