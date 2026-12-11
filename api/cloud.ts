import express, { type Request, type Response } from 'express';
import { createCloudRouter } from '../server/cloud-proxy.js';

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use('/api/cloud', createCloudRouter());
app.use('/', createCloudRouter());

export default function handler(req: Request, res: Response): void {
  const qPath = typeof req.query?.__path === 'string' ? req.query.__path : '';
  if (qPath) {
    const qs = new URLSearchParams();
    Object.entries(req.query || {}).forEach(([k, v]) => {
      if (k === '__path') return;
      if (Array.isArray(v)) v.forEach((item) => qs.append(k, String(item)));
      else if (v != null) qs.append(k, String(v));
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    req.url = `/${qPath.replace(/^\/+/, '')}${suffix}`;
  }
  app(req, res);
}
