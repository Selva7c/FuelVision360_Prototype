import { initializeApp, type FirebaseApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, type Auth } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, type Functions } from 'firebase/functions';
import appletConfig from '../firebase-applet-config.json';

export const DEFAULT_STATION_ID = 'station-main';

interface ResolvedFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  firestoreDatabaseId?: string;
}

const viteEnv: Record<string, string | undefined> =
  typeof import.meta !== 'undefined' &&
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ? (import.meta as unknown as { env: Record<string, string | undefined> }).env
    : {};

export const BOOTSTRAPPED_SUPER_ADMIN_EMAIL =
  (viteEnv.VITE_BOOTSTRAP_SUPER_ADMIN_EMAIL || 'kumar.selva.c@gmail.com').trim();

const resolvedConfig: ResolvedFirebaseConfig = {
  apiKey: viteEnv.VITE_FIREBASE_API_KEY || appletConfig.apiKey || '',
  authDomain: viteEnv.VITE_FIREBASE_AUTH_DOMAIN || appletConfig.authDomain || '',
  projectId: viteEnv.VITE_FIREBASE_PROJECT_ID || appletConfig.projectId || '',
  storageBucket: viteEnv.VITE_FIREBASE_STORAGE_BUCKET || appletConfig.storageBucket || '',
  messagingSenderId: viteEnv.VITE_FIREBASE_MESSAGING_SENDER_ID || appletConfig.messagingSenderId || '',
  appId: viteEnv.VITE_FIREBASE_APP_ID || appletConfig.appId || '',
  firestoreDatabaseId: viteEnv.VITE_FIREBASE_DATABASE_ID || appletConfig.firestoreDatabaseId || '',
};

const configuredDatabaseId = (resolvedConfig.firestoreDatabaseId || '').trim();

export const isFirebaseConfigured = Boolean(
  resolvedConfig.apiKey &&
  resolvedConfig.projectId &&
  resolvedConfig.appId &&
  resolvedConfig.projectId !== 'remixed-project-id' &&
  configuredDatabaseId.length > 0 &&
  configuredDatabaseId !== '(default)'
);

export const firebaseProjectId = resolvedConfig.projectId;
export const firestoreDatabaseId = configuredDatabaseId;
export const firebaseFunctionsRegion = (viteEnv.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1').trim();

function shouldUseLocalEmulators(): boolean {
  if (typeof window === 'undefined') return false;
  const isLocalHost =
    window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  if (!isLocalHost) return false;
  if (viteEnv.VITE_USE_FIREBASE_EMULATORS === 'true') return true;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('emulators') === '1') {
      window.sessionStorage.setItem('FV360_USE_EMULATORS', '1');
      return true;
    }
    return window.sessionStorage.getItem('FV360_USE_EMULATORS') === '1';
  } catch {
    return false;
  }
}

export const usingFirebaseEmulators = shouldUseLocalEmulators();

let app: FirebaseApp | null = null;
let dbInstance: Firestore | null = null;
let authInstance: Auth | null = null;
let functionsInstance: Functions | null = null;

if (isFirebaseConfigured) {
  app = initializeApp({
    apiKey: resolvedConfig.apiKey,
    authDomain: resolvedConfig.authDomain,
    projectId: resolvedConfig.projectId,
    storageBucket: resolvedConfig.storageBucket,
    messagingSenderId: resolvedConfig.messagingSenderId,
    appId: resolvedConfig.appId,
  });
  // Strict named-database binding — never fall back silently to (default)
  dbInstance = getFirestore(app, configuredDatabaseId);
  authInstance = getAuth(app);
  functionsInstance = getFunctions(app, firebaseFunctionsRegion);

  if (usingFirebaseEmulators) {
    connectAuthEmulator(authInstance, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(dbInstance, '127.0.0.1', 8085);
    connectFunctionsEmulator(functionsInstance, '127.0.0.1', 5001);
  }
}

export const db = dbInstance as Firestore;
export const auth = authInstance as Auth;
export const functions = functionsInstance as Functions;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function parseFriendlyError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed.error) {
      if (parsed.error.includes('Missing or insufficient permissions')) {
        return `Permission denied on ${parsed.path || 'Firestore'} (${parsed.operationType || 'operation'}). Ensure your account is verified and has the required role.`;
      }
      if (parsed.error.includes('Quota exceeded')) {
        return `Firestore daily quota exceeded. Quota resets at midnight Pacific. Database: https://console.firebase.google.com/project/${firebaseProjectId}/firestore/databases/${firestoreDatabaseId}/data?openUpgradeDialog=true`;
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return raw;
}

export async function testConnection(): Promise<{ ok: boolean; offline: boolean }> {
  if (!isFirebaseConfigured || !dbInstance) {
    return { ok: false, offline: true };
  }
  try {
    await getDocFromServer(doc(dbInstance, 'test', 'connection'));
    return { ok: true, offline: false };
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return { ok: false, offline: true };
    }
    // Permission denied on test/connection confirms live server connectivity.
    return { ok: true, offline: false };
  }
}

if (isFirebaseConfigured && typeof window !== 'undefined') {
  void testConnection();
}
