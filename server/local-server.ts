import { exec } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import sea from 'node:sea';
import express, { type NextFunction, type Request, type Response } from 'express';

import adminRecordsHandler from '../api/admin/records.js';
import authContractorsHandler from '../api/auth/contractors.js';
import authLoginHandler from '../api/auth/login.js';
import authPasswordHandler from '../api/auth/password.js';
import authPrepareHandler from '../api/auth/prepare.js';
import authSessionHandler from '../api/auth/session.js';
import { createCloudRouter } from './cloud-proxy.js';
import {
  ensureConfigTemplate,
  getConfigFilePath,
  getRuntimeBaseDir,
  loadExternalEnvFile,
  readServerConfig,
} from './config-store.js';
import { isFirebaseAdminConfigured } from './firebase-admin.js';

process.env.LOCAL_SERVER = 'true';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function requireFirebaseAdminMiddleware(_req: Request, res: Response, next: NextFunction): void {
  if (!isFirebaseAdminConfigured()) {
    res.status(503).json({
      error:
        'لم يتم ضبط مفتاح Firebase Admin (FIREBASE_SERVICE_ACCOUNT_JSON) في ملف server-config.json أو .env بجانب البرنامج.',
    });
    return;
  }
  next();
}

function buildEmbeddedAssetLookup(): Map<string, Buffer> | null {
  try {
    if (!sea.isSea()) return null;
    const keys = sea.getAssetKeys();
    const map = new Map<string, Buffer>();
    for (const key of keys) {
      if (!key.startsWith('dist/')) continue;
      const webPath = '/' + key.slice('dist/'.length).replace(/\\/g, '/');
      const raw = sea.getRawAsset(key);
      map.set(webPath, Buffer.from(raw));
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  }
}

function openBrowser(url: string): void {
  if (process.argv.includes('--no-open') || process.env.NO_OPEN === '1') return;
  if (process.platform === 'win32') {
    exec(`cmd /c start "" "${url}"`, { windowsHide: true });
  } else if (process.platform === 'darwin') {
    exec(`open "${url}"`);
  } else {
    exec(`xdg-open "${url}"`);
  }
}

function listenOnAvailablePort(
  server: http.Server,
  host: string,
  startPort: number,
  maxTries = 20
): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    let attempts = 0;

    const tryListen = () => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE' && attempts < maxTries) {
          attempts++;
          port++;
          tryListen();
        } else {
          reject(err);
        }
      };

      const onListening = () => {
        server.removeListener('error', onError);
        resolve(port);
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };

    tryListen();
  });
}

async function isExistingServerRunning(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return false;
    const data = (await res.json().catch(() => ({}))) as { mode?: string };
    return data?.mode === 'local-server';
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  loadExternalEnvFile();
  ensureConfigTemplate();
  const cfg = readServerConfig();
  const host = '127.0.0.1';
  const preferredPort = cfg.port || 3001;

  if (await isExistingServerRunning(host, preferredPort)) {
    openBrowser(`http://${host}:${preferredPort}`);
    return;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '700mb' }));

  const httpServer = http.createServer(app);
  let shutdownTimer: NodeJS.Timeout | null = null;

  const performShutdown = () => {
    try {
      httpServer.closeAllConnections?.();
      httpServer.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 400).unref();
  };

  // Cancel any pending close-beacon shutdown if the user merely refreshed the page.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (req.path !== '/api/shutdown' && shutdownTimer) {
      clearTimeout(shutdownTimer);
      shutdownTimer = null;
    }
    next();
  });

  app.post('/api/shutdown', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const immediate = req.query.immediate === '1';
    if (shutdownTimer) clearTimeout(shutdownTimer);
    shutdownTimer = setTimeout(performShutdown, immediate ? 150 : 1500);
    res.json({ ok: true, shuttingDown: true });
  });

  // Local healthcheck
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      mode: 'local-server',
      firebaseAdminConfigured: isFirebaseAdminConfigured(),
      cloudConfigured: Boolean(readServerConfig().cloudToken),
    });
  });

  // Cloud storage proxy (FileJump hidden behind local server)
  app.use('/api/cloud', createCloudRouter());

  // Firebase Admin auth & admin endpoints
  app.all('/api/auth/login', requireFirebaseAdminMiddleware, (req, res) => void authLoginHandler(req, res));
  app.all('/api/auth/session', requireFirebaseAdminMiddleware, (req, res) => void authSessionHandler(req, res));
  app.all('/api/auth/contractors', requireFirebaseAdminMiddleware, (req, res) => void authContractorsHandler(req, res));
  app.all('/api/auth/password', requireFirebaseAdminMiddleware, (req, res) => void authPasswordHandler(req, res));
  app.all('/api/auth/prepare', requireFirebaseAdminMiddleware, (req, res) => void authPrepareHandler(req, res));
  app.all('/api/admin/records', requireFirebaseAdminMiddleware, (req, res) => void adminRecordsHandler(req, res));

  // Static frontend serving (embedded SEA assets first, then disk dist/)
  const embeddedAssets = buildEmbeddedAssetLookup();
  const diskDistCandidates = [
    path.join(getRuntimeBaseDir(), 'dist'),
    path.join(process.cwd(), 'dist'),
  ];
  const diskDistDir = diskDistCandidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) || '';

  if (embeddedAssets) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      const reqPath = req.path === '/' ? '/index.html' : req.path;
      const asset = embeddedAssets.get(reqPath) ?? (!reqPath.startsWith('/api/') ? embeddedAssets.get('/index.html') : undefined);
      if (!asset) {
        next();
        return;
      }
      const targetPath = embeddedAssets.has(reqPath) ? reqPath : '/index.html';
      res.setHeader('Content-Type', getMimeType(targetPath));
      if (targetPath === '/index.html') {
        res.setHeader('Cache-Control', 'no-cache');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
      res.send(asset);
    });
  } else if (diskDistDir) {
    app.use(express.static(diskDistDir, { index: 'index.html' }));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(diskDistDir, 'index.html'));
    });
  } else {
    app.get('/', (_req: Request, res: Response) => {
      res.status(503).send('لم يتم العثور على ملفات الواجهة المبنية (dist).');
    });
  }

  const actualPort = await listenOnAvailablePort(httpServer, host, preferredPort);
  const url = `http://${host}:${actualPort}`;

  console.log('====================================================');
  console.log('  منصة متابعة فواتير الصيانة والطوارئ - الخادم المحلي');
  console.log('====================================================');
  console.log(`  الرابط المحلي : ${url}`);
  console.log(`  ملف الإعدادات : ${getConfigFilePath()}`);
  console.log(`  Firebase Admin: ${isFirebaseAdminConfigured() ? 'مُفعل' : 'غير مضبوط (اختياري للخادم)'}`);
  console.log(`  الأرشفة السحابية: ${cfg.cloudToken ? 'مُفعلة' : 'تحتاج إدخال المفتاح من الإعدادات'}`);
  console.log('  لا تغلق هذه النافذة أثناء استخدام البرنامج.');
  console.log('====================================================');

  openBrowser(url);
}

main().catch((err) => {
  console.error('فشل تشغيل الخادم المحلي:', err);
  process.exit(1);
});
