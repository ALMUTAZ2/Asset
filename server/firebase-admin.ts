import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

let cachedApp: App | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

/** Returns true when FIREBASE_SERVICE_ACCOUNT_JSON is present and valid JSON. */
export function isFirebaseAdminConfigured(): boolean {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Boolean(parsed?.project_id && parsed?.client_email && parsed?.private_key);
  } catch {
    return false;
  }
}

function getOrInitAdmin(): { app: App; auth: Auth; db: Firestore } {
  if (cachedApp && cachedAuth && cachedDb) {
    return { app: cachedApp, auth: cachedAuth, db: cachedDb };
  }

  const serviceAccountJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!serviceAccountJson) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is required for server-side Firebase operations.');
  }

  const serviceAccount = JSON.parse(serviceAccountJson) as {
    project_id: string;
    client_email: string;
    private_key: string;
  };

  const app =
    getApps()[0] ??
    initializeApp({
      credential: cert({
        projectId: serviceAccount.project_id,
        clientEmail: serviceAccount.client_email,
        privateKey: serviceAccount.private_key.replace(/\\n/g, '\n'),
      }),
      projectId: firebaseConfig.projectId,
    });

  const auth = getAuth(app);
  const db =
    !firebaseConfig.firestoreDatabaseId || firebaseConfig.firestoreDatabaseId === '(default)'
      ? getFirestore(app)
      : getFirestore(app, firebaseConfig.firestoreDatabaseId);

  cachedApp = app;
  cachedAuth = auth;
  cachedDb = db;
  return { app, auth, db };
}

/**
 * Lazy proxies so importing this module in standalone local-server mode does not
 * crash at startup when FIREBASE_SERVICE_ACCOUNT_JSON has not been configured yet.
 */
export const adminAuth: Auth = new Proxy({} as Auth, {
  get(_target, prop) {
    const { auth } = getOrInitAdmin();
    const val = (auth as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof val === 'function' ? val.bind(auth) : val;
  },
});

export const adminDb: Firestore = new Proxy({} as Firestore, {
  get(_target, prop) {
    const { db } = getOrInitAdmin();
    const val = (db as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof val === 'function' ? val.bind(db) : val;
  },
});

export { FieldValue, firebaseConfig };
