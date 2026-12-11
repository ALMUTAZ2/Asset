import fs from 'node:fs';
import path from 'node:path';
import sea from 'node:sea';

export const DEFAULT_CLOUD_API_BASE = 'https://filejump.com/api/v1';
export const DEFAULT_BASE_FOLDER = 'Asset';
export const DEFAULT_CLOUD_TOKEN = '5143|gIfZRyMkuvmM1XAK4SbByu2OFH8tcKyMlRbun3Ohb955343b';

export interface ServerConfigData {
  port?: number;
  cloudApiBase?: string;
  cloudToken?: string;
  baseFolder?: string;
  connectedUser?: string;
  firebaseServiceAccountJson?: string;
}

const CONFIG_FILENAME = 'server-config.json';
let runtimeConfigOverride: Partial<ServerConfigData> = {};

/**
 * Resolve the directory where external config (.env, server-config.json) lives.
 * When packaged as a Node Single Executable Application (SEA), use the folder
 * containing the .exe; otherwise use the current working directory.
 */
export function getRuntimeBaseDir(): string {
  try {
    if (sea.isSea()) {
      return path.dirname(process.execPath);
    }
  } catch {
    // node:sea may throw if not available
  }
  return process.cwd();
}

export function getConfigFilePath(): string {
  return path.join(getRuntimeBaseDir(), CONFIG_FILENAME);
}

/**
 * Load key=value pairs from .env next to the executable (or cwd) without
 * overriding already-defined environment variables.
 */
export function loadExternalEnvFile(): void {
  const envPath = path.join(getRuntimeBaseDir(), '.env');
  if (!fs.existsSync(envPath)) return;

  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env) || !process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('Warning: Could not parse .env file:', err);
  }
}

export function readServerConfig(): ServerConfigData {
  const cfgPath = getConfigFilePath();
  let fileData: ServerConfigData = {};

  if (fs.existsSync(cfgPath)) {
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
      fileData = JSON.parse(raw) as ServerConfigData;
    } catch (err) {
      console.warn('Warning: Could not parse server-config.json:', err);
    }
  }

  // Allow environment variables to supply or override secrets
  const envToken = (process.env.FILEJUMP_API_TOKEN || process.env.CLOUD_API_TOKEN || '').trim();
  const envApiBase = (process.env.FILEJUMP_API_BASE || process.env.CLOUD_API_BASE || '').trim();
  const envBaseFolder = (process.env.CLOUD_BASE_FOLDER || '').trim();
  const envSa = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();

  if (!envSa && fileData.firebaseServiceAccountJson) {
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON =
      typeof fileData.firebaseServiceAccountJson === 'string'
        ? fileData.firebaseServiceAccountJson
        : JSON.stringify(fileData.firebaseServiceAccountJson);
  }

  return {
    port: Number(runtimeConfigOverride.port || fileData.port || process.env.PORT || 3001),
    cloudApiBase:
      (runtimeConfigOverride.cloudApiBase || '').trim() ||
      envApiBase ||
      (fileData.cloudApiBase || '').trim() ||
      DEFAULT_CLOUD_API_BASE,
    cloudToken:
      (runtimeConfigOverride.cloudToken || '').trim() ||
      envToken ||
      (fileData.cloudToken || '').trim() ||
      DEFAULT_CLOUD_TOKEN,
    baseFolder:
      (runtimeConfigOverride.baseFolder || '').trim() ||
      envBaseFolder ||
      (fileData.baseFolder || '').trim() ||
      DEFAULT_BASE_FOLDER,
    connectedUser: (runtimeConfigOverride.connectedUser ?? fileData.connectedUser ?? '').trim(),
    firebaseServiceAccountJson:
      envSa ||
      (typeof fileData.firebaseServiceAccountJson === 'string'
        ? fileData.firebaseServiceAccountJson
        : fileData.firebaseServiceAccountJson
          ? JSON.stringify(fileData.firebaseServiceAccountJson)
          : ''),
  };
}

export function writeServerConfig(patch: Partial<ServerConfigData>): ServerConfigData {
  const cfgPath = getConfigFilePath();
  let current: ServerConfigData = {};

  if (fs.existsSync(cfgPath)) {
    try {
      current = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '')) as ServerConfigData;
    } catch {
      current = {};
    }
  }

  const next: ServerConfigData = {
    ...current,
    ...patch,
  };

  // Never erase existing token unless explicitly replaced with a non-empty string
  if (patch.cloudToken === undefined || patch.cloudToken === '') {
    if (current.cloudToken) next.cloudToken = current.cloudToken;
  }

  runtimeConfigOverride = {
    ...runtimeConfigOverride,
    ...next,
  };

  try {
    fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // Ignore on read-only serverless filesystems (e.g. Vercel)
  }
  return readServerConfig();
}

export function ensureConfigTemplate(): void {
  const cfgPath = getConfigFilePath();
  if (fs.existsSync(cfgPath)) return;
  try {
    const template: ServerConfigData = {
      port: 3001,
      cloudApiBase: DEFAULT_CLOUD_API_BASE,
      cloudToken: '',
      baseFolder: DEFAULT_BASE_FOLDER,
      connectedUser: '',
      firebaseServiceAccountJson: '',
    };
    fs.writeFileSync(cfgPath, JSON.stringify(template, null, 2), 'utf8');
  } catch {
    // Ignore if directory is read-only
  }
}

export function maskToken(token: string): string {
  const clean = (token || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return '••••••';
  return `••••••${clean.slice(-4)}`;
}
