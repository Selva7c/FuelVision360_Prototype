/**
 * FuelVision 360 — Real Cloud Functions + Auth + Named Firestore Database Emulator Integration Suite
 *
 * Targets:
 * - Firebase Project: master-woodland-ww2pc
 * - Named Firestore Database: ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c
 * - Auth Emulator: 127.0.0.1:9099
 * - Firestore Emulator: 127.0.0.1:8080
 * - Cloud Functions Emulator: 127.0.0.1:5001
 *
 * Covers all 7 exported Cloud Functions and all 25 production-readiness integration scenarios.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  documentId,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  where,
  type Firestore,
} from 'firebase/firestore';
import {
  connectFunctionsEmulator,
  getFunctions,
  httpsCallable,
  type Functions,
} from 'firebase/functions';
import { getStationTodayISO } from '../utils/calculations';

const PROJECT_ID = 'master-woodland-ww2pc';
const DATABASE_ID = 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c';
const STATION_ID = 'station-main';
const OTHER_STATION = 'station-other';
const TODAY_IST = getStationTodayISO('Asia/Kolkata');
const PAST_DATE = '2026-12-10';
const AUTH_HOST = 'http://127.0.0.1:9099';
const FS_HOST = 'http://127.0.0.1:8085';
const PASSWORD = 'FuelVision#Test2026!';

interface ClientSession {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  fns: Functions;
}

const activeSessions: ClientSession[] = [];

function createClientSession(name: string): ClientSession {
  const app = initializeApp(
    {
      apiKey: 'demo-emulator-api-key',
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
    },
    `${name}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  );
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH_HOST, { disableWarnings: true });
  const db = getFirestore(app, DATABASE_ID);
  connectFirestoreEmulator(db, '127.0.0.1', 8085);
  const fns = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(fns, '127.0.0.1', 5001);
  const session = { app, auth, db, fns };
  activeSessions.push(session);
  return session;
}

async function clearEmulators(): Promise<void> {
  const [fsRes, authRes] = await Promise.all([
    fetch(`${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`, {
      method: 'DELETE',
    }),
    fetch(`${AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
      method: 'DELETE',
    }),
  ]);
  assert.ok(fsRes.ok, `Failed to clear Firestore emulator named DB: ${fsRes.status}`);
  assert.ok(authRes.ok, `Failed to clear Auth emulator: ${authRes.status}`);
}

async function createAuthUser(params: {
  uid: string;
  email: string;
  displayName: string;
  emailVerified?: boolean;
}): Promise<void> {
  const createRes = await fetch(
    `${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner',
      },
      body: JSON.stringify({
        localId: params.uid,
        email: params.email,
        password: PASSWORD,
        displayName: params.displayName,
        emailVerified: params.emailVerified ?? true,
      }),
    }
  );
  if (!createRes.ok) {
    const text = await createRes.text();
    throw new Error(`createAuthUser(${params.uid}) failed: ${createRes.status} ${text}`);
  }
}

async function lookupAuthUser(uid: string): Promise<{
  localId: string;
  email?: string;
  emailVerified?: boolean;
  customAttributes?: string;
  validSince?: string;
}> {
  const res = await fetch(
    `${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:lookup`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner',
      },
      body: JSON.stringify({ localId: [uid] }),
    }
  );
  assert.ok(res.ok, `lookupAuthUser(${uid}) failed: ${res.status}`);
  const json = (await res.json()) as { users?: Array<Record<string, unknown>> };
  assert.ok(json.users && json.users.length === 1, `User ${uid} not found in Auth Emulator`);
  return json.users[0] as {
    localId: string;
    email?: string;
    emailVerified?: boolean;
    customAttributes?: string;
    validSince?: string;
  };
}

function toFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((v) => toFirestoreValue(v)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(val: Record<string, unknown> | undefined): unknown {
  if (!val) return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: Array<Record<string, unknown>> }).values || [];
    return arr.map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const fields = (val.mapValue as { fields?: Record<string, Record<string, unknown>> }).fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

async function adminSetDoc(colPath: string, docId: string, data: Record<string, unknown>): Promise<void> {
  const fields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  const url = `${FS_HOST}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${colPath}/${docId}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`adminSetDoc(${colPath}/${docId}) failed: ${res.status} ${text}`);
  }
}

async function adminGetDoc(colPath: string, docId: string): Promise<Record<string, unknown> | null> {
  const url = `${FS_HOST}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${colPath}/${docId}`;
  const res = await fetch(url, {
    headers: { Authorization: 'Bearer owner' },
  });
  if (res.status === 404) return null;
  assert.ok(res.ok, `adminGetDoc(${colPath}/${docId}) failed: ${res.status}`);
  const json = (await res.json()) as { fields?: Record<string, Record<string, unknown>> };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(json.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

async function adminListCollection(colPath: string): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const url = `${FS_HOST}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${colPath}?pageSize=200`;
  const res = await fetch(url, {
    headers: { Authorization: 'Bearer owner' },
  });
  assert.ok(res.ok, `adminListCollection(${colPath}) failed: ${res.status}`);
  const json = (await res.json()) as {
    documents?: Array<{ name: string; fields?: Record<string, Record<string, unknown>> }>;
  };
  return (json.documents || []).map((d) => {
    const id = d.name.split('/').pop() || '';
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d.fields || {})) {
      data[k] = fromFirestoreValue(v);
    }
    return { id, data };
  });
}

async function signInAs(email: string): Promise<ClientSession> {
  const session = createClientSession(email.split('@')[0]);
  await signInWithEmailAndPassword(session.auth, email, PASSWORD);
  return session;
}

async function expectCallableCode(
  promise: Promise<unknown>,
  expectedCodes: string[],
  contextLabel: string
): Promise<void> {
  try {
    await promise;
    assert.fail(`${contextLabel}: expected callable error (${expectedCodes.join('|')}) but succeeded`);
  } catch (err: unknown) {
    const code = String((err as { code?: string })?.code || '');
    const matched = expectedCodes.some((c) => code === c || code === `functions/${c}`);
    assert.ok(
      matched,
      `${contextLabel}: expected code in [${expectedCodes.join(', ')}], got "${code}" (${(err as Error)?.message})`
    );
  }
}

async function seedBaseEnvironment(): Promise<void> {
  await clearEmulators();

  const users = [
    { uid: 'boot_sa_uid', email: 'kumar.selva.c@gmail.com', displayName: 'Selva Kumar', role: 'super_admin', stationId: STATION_ID, active: true, emailVerified: true },
    { uid: 'sa2_uid', email: 'sa2@durai.in', displayName: 'Second Super Admin', role: 'super_admin', stationId: STATION_ID, active: true, emailVerified: true },
    { uid: 'adm_uid', email: 'admin@durai.in', displayName: 'Station Admin', role: 'admin', stationId: STATION_ID, active: true, emailVerified: true },
    { uid: 'own_uid', email: 'owner@durai.in', displayName: 'Station Owner', role: 'owner', stationId: STATION_ID, active: true, emailVerified: true },
    { uid: 'sup_uid', email: 'sup@durai.in', displayName: 'Shift Supervisor', role: 'supervisor_manager', stationId: STATION_ID, active: true, emailVerified: true },
    { uid: 'op_uid', email: 'op@durai.in', displayName: 'Shift Operator', role: 'shift_operator', stationId: STATION_ID, active: true, emailVerified: true },
    { uid: 'unverified_uid', email: 'unverified@durai.in', displayName: 'Unverified User', role: 'admin', stationId: STATION_ID, active: true, emailVerified: false },
    { uid: 'deactivated_uid', email: 'deactivated@durai.in', displayName: 'Deactivated Admin', role: 'admin', stationId: STATION_ID, active: false, emailVerified: true },
    { uid: 'other_sa_uid', email: 'other-sa@otherpump.in', displayName: 'Other Station SA', role: 'super_admin', stationId: OTHER_STATION, active: true, emailVerified: true },
  ];

  for (const u of users) {
    await createAuthUser({
      uid: u.uid,
      email: u.email,
      displayName: u.displayName,
      emailVerified: u.emailVerified,
    });
    await adminSetDoc('users', u.uid, {
      uid: u.uid,
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      stationId: u.stationId,
      active: u.active,
    });
  }

  await adminSetDoc('stationConfig', STATION_ID, {
    stationId: STATION_ID,
    modules: { dashboard: true, retail: true, lubricants: false },
    currency: 'INR',
    currencySymbol: '₹',
    dateFormat: 'DD-MM-YYYY',
    timeZone: 'Asia/Kolkata',
    allowFutureDates: false,
    pettyCashFloatAmount: 5000,
    configVersion: 1,
  });

  await adminSetDoc('stationConfig', OTHER_STATION, {
    stationId: OTHER_STATION,
    modules: { dashboard: true, retail: true, lubricants: false },
    timeZone: 'Asia/Kolkata',
    allowFutureDates: false,
    configVersion: 1,
  });
}

test.after(async () => {
  for (const s of activeSessions) {
    try {
      await signOut(s.auth);
    } catch {
      // ignore
    }
    try {
      await deleteApp(s.app);
    } catch {
      // ignore
    }
  }
});

test('Named Database & Dashboard Access: Verified Bootstrap Super Admin (kumar.selva.c@gmail.com) reads all 11 collections on named DB ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c', async () => {
  await seedBaseEnvironment();

  const collections10 = [
    'staff',
    'tanks',
    'reportConfigurations',
    'tankerReceipts',
    'tankDips',
    'stockAdjustments',
    'creditLedger',
    'lubricantTransactions',
    'lubricant2TMeterReadings',
    'pettyCashMovements',
  ] as const;

  await adminSetDoc('baselineReferences', `${STATION_ID}_baseline_2026-12-17`, {
    stationId: STATION_ID,
    importedBy: 'boot_sa_uid',
  });
  for (const col of collections10) {
    await adminSetDoc(col, `${STATION_ID}_doc_1`, {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      status: 'submitted',
    });
  }

  const bootSession = await signInAs('kumar.selva.c@gmail.com');
  const baseSnap = await getDoc(doc(bootSession.db, 'baselineReferences', `${STATION_ID}_baseline_2026-12-17`));
  assert.equal(baseSnap.exists(), true, 'Bootstrap Super Admin must read baselineReferences on named DB');

  for (const col of collections10) {
    const snap = await getDocs(
      query(
        collection(bootSession.db, col),
        where('stationId', '==', STATION_ID),
        orderBy(documentId()),
        limit(500)
      )
    );
    assert.ok(snap.docs.length >= 1, `Bootstrap Super Admin must read ${col} on named DB`);
  }

  // Unauthenticated client on named DB must be denied
  const unauthSession = createClientSession('unauth_named_db');
  await assert.rejects(
    () => getDoc(doc(unauthSession.db, 'baselineReferences', `${STATION_ID}_baseline_2026-12-17`)),
    /permission|PERMISSION_DENIED/i
  );
});

test('Scenarios 1-6, 19, 23 & 25: Auth guards, deactivation, bootstrap SA, role escalation, cross-station isolation, H. Modules guard, malformed payloads, and token revocation + syncUserRoleClaims trigger', async () => {
  await seedBaseEnvironment();

  // Scenario 1: Unauthenticated request rejection
  const unauth = createClientSession('unauth_call');
  await expectCallableCode(
    httpsCallable(unauth.fns, 'updateStationModulesSuperAdminOnly')({
      stationId: STATION_ID,
      modules: { dashboard: true },
    }),
    ['unauthenticated'],
    'Scenario 1 (unauthenticated)'
  );

  // Scenario 2: Unverified email rejection
  const unverified = await signInAs('unverified@durai.in');
  await expectCallableCode(
    httpsCallable(unverified.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'supervisor_manager',
      active: true,
    }),
    ['permission-denied'],
    'Scenario 2 (unverified email)'
  );

  // Scenario 3: Deactivated user rejection (regular + deactivated bootstrap Super Admin!)
  const deact = await signInAs('deactivated@durai.in');
  await expectCallableCode(
    httpsCallable(deact.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'supervisor_manager',
      active: true,
    }),
    ['permission-denied'],
    'Scenario 3a (deactivated admin)'
  );

  // Deactivate bootstrap SA temporarily and prove callable rejects even bootstrap email!
  await adminSetDoc('users', 'boot_sa_uid', {
    uid: 'boot_sa_uid',
    email: 'kumar.selva.c@gmail.com',
    displayName: 'Selva Kumar',
    role: 'super_admin',
    stationId: STATION_ID,
    active: false,
  });
  const bootDeactSession = await signInAs('kumar.selva.c@gmail.com');
  await expectCallableCode(
    httpsCallable(bootDeactSession.fns, 'updateStationModulesSuperAdminOnly')({
      stationId: STATION_ID,
      modules: { dashboard: true, retail: true, lubricants: true },
    }),
    ['permission-denied'],
    'Scenario 3b (deactivated bootstrap Super Admin)'
  );
  // Restore bootstrap SA to active
  await adminSetDoc('users', 'boot_sa_uid', {
    uid: 'boot_sa_uid',
    email: 'kumar.selva.c@gmail.com',
    displayName: 'Selva Kumar',
    role: 'super_admin',
    stationId: STATION_ID,
    active: true,
  });

  // Scenario 4 & 19: Bootstrap Super Admin allowed on H. Modules; Admin DENIED!
  const boot = await signInAs('kumar.selva.c@gmail.com');
  const admin = await signInAs('admin@durai.in');
  const op = await signInAs('op@durai.in');
  const otherSa = await signInAs('other-sa@otherpump.in');

  await expectCallableCode(
    httpsCallable(admin.fns, 'updateStationModulesSuperAdminOnly')({
      stationId: STATION_ID,
      modules: { dashboard: true, retail: true, lubricants: true },
    }),
    ['permission-denied'],
    'Scenario 19a (Admin denied H. Modules)'
  );
  const modRes = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { lubricants: true },
    reason: 'Enable lubricants module for production pilot',
    idempotencyKey: 'mod_lube_enable_1',
  });
  const modPayload = modRes.data as {
    ok: boolean;
    modules: Record<string, boolean>;
    configVersion: number;
    unchanged?: boolean;
    changedKeys?: string[];
  };
  assert.equal(modPayload.ok, true, 'Scenario 4/19b (Bootstrap SA allowed H. Modules)');
  assert.equal(modPayload.unchanged, false);
  assert.equal(modPayload.modules.lubricants, true);
  // Unrelated existing module settings MUST be preserved when updating a subset!
  assert.equal(modPayload.modules.dashboard, true, 'Unrelated dashboard flag must be preserved');
  assert.equal(modPayload.modules.retail, true, 'Unrelated retail flag must be preserved');
  assert.equal(modPayload.modules.creditLedger, false, 'Credit Ledger remains false by default');
  assert.ok(modPayload.configVersion >= 2, 'configVersion must increment on save');
  const cfgAfter = await adminGetDoc('stationConfig', STATION_ID);
  assert.equal((cfgAfter?.modules as Record<string, boolean>)?.lubricants, true);
  assert.equal((cfgAfter?.modules as Record<string, boolean>)?.dashboard, true);

  const auditsAfterEnableLube = (await adminListCollection('auditLogs')).filter(
    (a) => a.data.operation === 'update_station_modules'
  );
  assert.equal(auditsAfterEnableLube.length, 1, 'Enabling Lubricants must create exactly 1 server audit log entry');

  // Idempotency Check A: Exact retry with same idempotencyKey MUST succeed with unchanged=true, NO version bump, NO duplicate audit!
  const retrySameKey = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { lubricants: true },
    reason: 'Retry same idempotency key',
    idempotencyKey: 'mod_lube_enable_1',
  });
  const retrySameKeyData = retrySameKey.data as { ok: boolean; configVersion: number; unchanged?: boolean };
  assert.equal(retrySameKeyData.ok, true);
  assert.equal(retrySameKeyData.unchanged, true, 'Duplicate idempotencyKey retry must report unchanged=true');
  assert.equal(retrySameKeyData.configVersion, modPayload.configVersion, 'Retry must NOT bump configVersion');

  // Idempotency Check B: Re-submitting identical unchanged module flags with a new key MUST also be a clean no-op!
  const retryUnchanged = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { lubricants: true },
    reason: 'Re-submit unchanged flags',
    idempotencyKey: 'mod_lube_enable_2',
  });
  const retryUnchangedData = retryUnchanged.data as { ok: boolean; configVersion: number; unchanged?: boolean };
  assert.equal(retryUnchangedData.ok, true);
  assert.equal(retryUnchangedData.unchanged, true, 'Unchanged module flags save must report unchanged=true');
  assert.equal(retryUnchangedData.configVersion, modPayload.configVersion, 'Unchanged save must NOT bump configVersion');

  const auditsAfterRetries = (await adminListCollection('auditLogs')).filter(
    (a) => a.data.operation === 'update_station_modules'
  );
  assert.equal(auditsAfterRetries.length, 1, 'Idempotent retries MUST NOT create duplicate audit log entries');

  // Disable Lubricants -> Enable Credit Ledger -> Disable Credit Ledger (verifying unrelated flags remain untouched)
  const disableLubeRes = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { lubricants: false },
    reason: 'Disable lubricants after pilot',
    idempotencyKey: 'mod_lube_disable_1',
  });
  const disableLubeData = disableLubeRes.data as { ok: boolean; modules: Record<string, boolean>; configVersion: number; unchanged?: boolean };
  assert.equal(disableLubeData.ok, true);
  assert.equal(disableLubeData.unchanged, false);
  assert.equal(disableLubeData.modules.lubricants, false);
  assert.equal(disableLubeData.modules.creditLedger, false);
  assert.equal(disableLubeData.configVersion, modPayload.configVersion + 1);

  const enableCreditOnlyRes = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { creditLedger: true },
    reason: 'Enable credit ledger independently',
    idempotencyKey: 'mod_credit_enable_1',
  });
  const enableCreditData = enableCreditOnlyRes.data as { ok: boolean; modules: Record<string, boolean>; configVersion: number };
  assert.equal(enableCreditData.modules.creditLedger, true);
  assert.equal(enableCreditData.modules.lubricants, false, 'Enabling Credit Ledger must NOT re-enable Lubricants');
  assert.equal(enableCreditData.modules.retail, true, 'Unrelated retail flag must remain preserved');

  const disableCreditRes = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { creditLedger: false },
    reason: 'Disable credit ledger cleanly',
    idempotencyKey: 'mod_credit_disable_1',
  });
  const disableCreditData = disableCreditRes.data as { ok: boolean; modules: Record<string, boolean> };
  assert.equal(disableCreditData.modules.creditLedger, false);
  assert.equal(disableCreditData.modules.lubricants, false);

  const auditsAfterFullCycle = (await adminListCollection('auditLogs')).filter(
    (a) => a.data.operation === 'update_station_modules'
  );
  assert.equal(auditsAfterFullCycle.length, 4, 'Exactly 4 real module transitions must produce 4 audit log entries');

  // Unknown module keys MUST be rejected with invalid-argument
  await expectCallableCode(
    httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
      stationId: STATION_ID,
      modules: { unknownHackModule: true },
    }),
    ['invalid-argument'],
    'Scenario 19c (unknown module key rejected)'
  );

  // Scenario 5: Role escalation prevention (Admin cannot promote to super_admin or touch super_admin; Operator denied)
  await expectCallableCode(
    httpsCallable(admin.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'super_admin',
      active: true,
    }),
    ['permission-denied'],
    'Scenario 5a (Admin promoting to super_admin)'
  );
  await expectCallableCode(
    httpsCallable(admin.fns, 'assignStaffUserRole')({
      targetUid: 'sa2_uid',
      targetRole: 'admin',
      active: true,
    }),
    ['permission-denied'],
    'Scenario 5b (Admin demoting super_admin)'
  );
  await expectCallableCode(
    httpsCallable(op.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'admin',
      active: true,
    }),
    ['permission-denied'],
    'Scenario 5c (Operator calling assignStaffUserRole)'
  );

  // Scenario 6: Cross-station access denial
  await expectCallableCode(
    httpsCallable(otherSa.fns, 'updateStationModulesSuperAdminOnly')({
      stationId: STATION_ID,
      modules: { dashboard: true },
    }),
    ['permission-denied'],
    'Scenario 6a (Cross-station H. Modules)'
  );
  await expectCallableCode(
    httpsCallable(otherSa.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'supervisor_manager',
      active: true,
    }),
    ['permission-denied'],
    'Scenario 6b (Cross-station assignStaffUserRole)'
  );

  // Scenario 23: Malformed payloads rejected with invalid-argument
  await expectCallableCode(
    httpsCallable(boot.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'bogus_role',
      active: true,
    }),
    ['invalid-argument'],
    'Scenario 23a (invalid role)'
  );
  await expectCallableCode(
    httpsCallable(boot.fns, 'assignStaffUserRole')({
      targetUid: 'op_uid',
      targetRole: 'admin',
      active: 'yes',
    }),
    ['invalid-argument'],
    'Scenario 23b (non-boolean active)'
  );
  await expectCallableCode(
    httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
      stationId: STATION_ID,
      modules: { dashboard: 'true' },
    }),
    ['invalid-argument'],
    'Scenario 23c (non-boolean module flag)'
  );

  // Scenario 25: Account deactivation & token revocation + custom claims sync
  const beforeUser = await lookupAuthUser('op_uid');
  const beforeValidSince = Number(beforeUser.validSince || '0');

  // Wait 1.1s so validSince (Unix epoch seconds) visibly advances on revokeRefreshTokens
  await new Promise((r) => setTimeout(r, 1100));

  const deactRes = await httpsCallable(admin.fns, 'assignStaffUserRole')({
    targetUid: 'op_uid',
    targetRole: 'shift_operator',
    active: false,
    reason: 'Operator left station employment',
  });
  assert.equal((deactRes.data as { ok: boolean; revokedTokens: boolean }).ok, true);
  assert.equal((deactRes.data as { ok: boolean; revokedTokens: boolean }).revokedTokens, true);

  // Verify custom claims & token revocation timestamp updated in Auth Emulator!
  const afterDeactUser = await lookupAuthUser('op_uid');
  const claims = JSON.parse(afterDeactUser.customAttributes || '{}') as Record<string, unknown>;
  assert.equal(claims.role, 'revoked', 'Deactivated user custom claim role must be revoked');
  assert.equal(claims.active, false, 'Deactivated user custom claim active must be false');
  assert.ok(
    Number(afterDeactUser.validSince || '0') > beforeValidSince,
    `revokeRefreshTokens must advance validSince (before=${beforeValidSince}, after=${afterDeactUser.validSince})`
  );

  // Also test sole-Super-Admin self-deactivation lockout guard:
  // First deactivate sa2_uid so boot_sa_uid is the sole active Super Admin
  await httpsCallable(boot.fns, 'assignStaffUserRole')({
    targetUid: 'sa2_uid',
    targetRole: 'super_admin',
    active: false,
    reason: 'Test sole SA guard',
  });
  await expectCallableCode(
    httpsCallable(boot.fns, 'assignStaffUserRole')({
      targetUid: 'boot_sa_uid',
      targetRole: 'super_admin',
      active: false,
    }),
    ['failed-precondition'],
    'Sole Super Admin self-deactivation lockout guard'
  );

  // Also verify Firestore trigger `syncUserRoleClaims` fires on direct /users/{uid} write
  await adminSetDoc('users', 'sup_uid', {
    uid: 'sup_uid',
    email: 'sup@durai.in',
    displayName: 'Shift Supervisor',
    role: 'owner',
    stationId: STATION_ID,
    active: true,
  });
  // Poll up to 4 seconds for asynchronous Firestore trigger to sync custom claims
  let syncedRole = '';
  for (let i = 0; i < 16; i++) {
    const u = await lookupAuthUser('sup_uid');
    const c = JSON.parse(u.customAttributes || '{}') as Record<string, unknown>;
    if (c.role === 'owner') {
      syncedRole = String(c.role);
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(syncedRole, 'owner', 'syncUserRoleClaims Firestore trigger must sync custom claims on named DB');
});

test('Scenarios 7, 8, 9, 20, 22: Retail shift submit/approve with server recalculation, SoD self-approval prevention, exceptional unlock, stale recordVersion, and server audit logs', async () => {
  await seedBaseEnvironment();

  // Seed a draft retail shift with INTENTIONALLY TAMPERED client totals (totalAmount = 1)
  await adminSetDoc('retailTransactions', 'rtx_1', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    shiftId: 'shift_morning',
    shiftName: 'Morning',
    operatorName: 'Shift Operator',
    status: 'draft',
    locked: false,
    totalMsLitres: 0,
    totalMsAmount: 0,
    totalHsdLitres: 0,
    totalHsdAmount: 0,
    totalLitres: 0,
    totalAmount: 1, // Tampered client total — server MUST recompute to 10,263.00!
    readingCount: 1,
    recordVersion: 1,
    createdBy: 'op_uid',
    updatedBy: 'op_uid',
  });
  await adminSetDoc('retailNozzleReadings', 'rnr_1', {
    transactionId: 'rtx_1',
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    nozzleNumber: 'P1',
    productCode: 'MS',
    openingReading: 1000,
    closingReading: 1105,
    testingQty: 5,
    sellingRate: 102.63,
    grossDispensedLitres: 0,
    netLitres: 0,
    salesAmount: 1, // Tampered — server MUST recompute to 100L * 102.63 = 10263!
    status: 'draft',
    locked: false,
    recordVersion: 1,
    createdBy: 'op_uid',
  });

  const op = await signInAs('op@durai.in');
  const sup = await signInAs('sup@durai.in');
  const own = await signInAs('owner@durai.in');
  const boot = await signInAs('kumar.selva.c@gmail.com');

  // Scenario 22: Stale recordVersion rejected with aborted
  await expectCallableCode(
    httpsCallable(op.fns, 'transitionRetailShiftState')({
      transactionId: 'rtx_1',
      targetStatus: 'submitted',
      expectedVersion: 99,
    }),
    ['aborted'],
    'Scenario 22a (stale retail recordVersion)'
  );

  // Scenario 7a: Operator submits draft shift -> server recalculates totals & bumps recordVersion to 2
  const submitRes = await httpsCallable(op.fns, 'transitionRetailShiftState')({
    transactionId: 'rtx_1',
    targetStatus: 'submitted',
    expectedVersion: 1,
  });
  assert.equal((submitRes.data as { ok: boolean }).ok, true);

  const afterSubmit = await adminGetDoc('retailTransactions', 'rtx_1');
  assert.equal(afterSubmit?.status, 'submitted');
  assert.equal(afterSubmit?.totalMsLitres, 100);
  assert.equal(afterSubmit?.totalMsAmount, 10263);
  assert.equal(afterSubmit?.totalAmount, 10263, 'Server must overwrite tampered client totalAmount');
  assert.equal(afterSubmit?.recordVersion, 2);

  // Scenario 8a: Operator CANNOT approve submitted shift (role + SoD)
  await expectCallableCode(
    httpsCallable(op.fns, 'transitionRetailShiftState')({
      transactionId: 'rtx_1',
      targetStatus: 'approved',
      expectedVersion: 2,
    }),
    ['permission-denied'],
    'Scenario 8a (Operator cannot approve)'
  );

  // Scenario 7b: Supervisor approves operator's shift -> locked=true, recordVersion=3
  const approveRes = await httpsCallable(sup.fns, 'transitionRetailShiftState')({
    transactionId: 'rtx_1',
    targetStatus: 'approved',
    expectedVersion: 2,
  });
  assert.equal((approveRes.data as { ok: boolean }).ok, true);
  const afterApprove = await adminGetDoc('retailTransactions', 'rtx_1');
  assert.equal(afterApprove?.status, 'approved');
  assert.equal(afterApprove?.locked, true);
  assert.equal(afterApprove?.recordVersion, 3);

  // Scenario 9: Approved shift hard-locked; Supervisor cannot unlock; Owner unlocks with reason -> unlockHistory recorded
  await expectCallableCode(
    httpsCallable(sup.fns, 'transitionRetailShiftState')({
      transactionId: 'rtx_1',
      targetStatus: 'draft',
      isExceptionalUnlock: true,
      reason: 'Supervisor attempt',
      expectedVersion: 3,
    }),
    ['permission-denied'],
    'Scenario 9a (Supervisor cannot unlock approved shift)'
  );
  await expectCallableCode(
    httpsCallable(own.fns, 'transitionRetailShiftState')({
      transactionId: 'rtx_1',
      targetStatus: 'draft',
      isExceptionalUnlock: true,
      reason: 'abc', // < 5 chars
      expectedVersion: 3,
    }),
    ['invalid-argument'],
    'Scenario 9b (short unlock reason rejected)'
  );
  const unlockRes = await httpsCallable(own.fns, 'transitionRetailShiftState')({
    transactionId: 'rtx_1',
    targetStatus: 'draft',
    isExceptionalUnlock: true,
    reason: 'Meter reading typo verified against pump totalizer photo',
    expectedVersion: 3,
  });
  assert.equal((unlockRes.data as { ok: boolean }).ok, true);
  const afterUnlock = await adminGetDoc('retailTransactions', 'rtx_1');
  assert.equal(afterUnlock?.status, 'draft');
  assert.equal(afterUnlock?.locked, false);
  assert.equal((afterUnlock?.unlockHistory as unknown[])?.length, 1);

  // Scenario 8b: Super Admin self-approval blocked without emergency override, allowed WITH explicit flag + >=10 char reason
  await adminSetDoc('retailTransactions', 'rtx_sa_self', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    shiftId: 'shift_night',
    shiftName: 'Night',
    operatorName: 'Selva Kumar',
    status: 'submitted',
    locked: false,
    recordVersion: 1,
    createdBy: 'boot_sa_uid',
    updatedBy: 'boot_sa_uid',
  });
  await adminSetDoc('retailNozzleReadings', 'rnr_sa_1', {
    transactionId: 'rtx_sa_self',
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    nozzleNumber: 'P2',
    productCode: 'HSD',
    openingReading: 200,
    closingReading: 250,
    testingQty: 0,
    sellingRate: 90.0,
    status: 'submitted',
    locked: false,
    recordVersion: 1,
    createdBy: 'boot_sa_uid',
  });
  await expectCallableCode(
    httpsCallable(boot.fns, 'transitionRetailShiftState')({
      transactionId: 'rtx_sa_self',
      targetStatus: 'approved',
      expectedVersion: 1,
    }),
    ['permission-denied'],
    'Scenario 8b (SA self-approval without emergency override)'
  );
  const emergRes = await httpsCallable(boot.fns, 'transitionRetailShiftState')({
    transactionId: 'rtx_sa_self',
    targetStatus: 'approved',
    expectedVersion: 1,
    emergencySelfApproval: true,
    emergencySelfApprovalReason: 'Solo emergency night shift audit closure',
  });
  assert.equal((emergRes.data as { ok: boolean }).ok, true);

  // Scenario 20: Verify immutable server_function audit logs were written
  const audits = await adminListCollection('auditLogs');
  const serverAudits = audits.filter((a) => a.data.auditSource === 'server_function');
  assert.ok(serverAudits.length >= 4, `Expected >=4 server_function audit logs, got ${serverAudits.length}`);
});

test('Scenarios 10, 11, 12, 22: UTR settlement, duplicate UTR rejection, non-digital rejection, and TRUE concurrent UTR race', async () => {
  await seedBaseEnvironment();

  for (const id of ['col_1', 'col_2', 'col_race_a', 'col_race_b']) {
    await adminSetDoc('collections', id, {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      paymentModeId: 'pm_upi',
      paymentModeName: 'PhonePe UPI',
      modeCategory: 'digital',
      amount: 5000,
      settlementStatus: 'pending',
      status: 'active',
      recordVersion: 1,
      createdBy: 'op_uid',
    });
  }
  await adminSetDoc('collections', 'col_cash', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    paymentModeId: 'pm_cash',
    paymentModeName: 'Cash',
    modeCategory: 'cash',
    amount: 3000,
    settlementStatus: 'na',
    status: 'active',
    recordVersion: 1,
    createdBy: 'op_uid',
  });

  const sup = await signInAs('sup@durai.in');
  const own = await signInAs('owner@durai.in');
  const op = await signInAs('op@durai.in');

  // Operator cannot settle UTR
  await expectCallableCode(
    httpsCallable(op.fns, 'settleDigitalCollectionUtr')({
      collectionId: 'col_1',
      utr: 'UTR-OP-1234',
      expectedVersion: 1,
    }),
    ['permission-denied'],
    'Operator denied UTR settlement'
  );

  // Cash collection cannot be settled with UTR
  await expectCallableCode(
    httpsCallable(sup.fns, 'settleDigitalCollectionUtr')({
      collectionId: 'col_cash',
      utr: 'UTR-CASH-1234',
      expectedVersion: 1,
    }),
    ['failed-precondition'],
    'Cash collection rejected for UTR settlement'
  );

  // Stale recordVersion rejected
  await expectCallableCode(
    httpsCallable(sup.fns, 'settleDigitalCollectionUtr')({
      collectionId: 'col_1',
      utr: 'UTR-STALE-1234',
      expectedVersion: 5,
    }),
    ['aborted'],
    'Scenario 22b (stale UTR recordVersion)'
  );

  // Scenario 10: Valid UTR settlement succeeds (normalizes spaces/case)
  const settle1 = await httpsCallable(sup.fns, 'settleDigitalCollectionUtr')({
    collectionId: 'col_1',
    utr: '  utr 9988 7766 ',
    expectedVersion: 1,
  });
  assert.equal((settle1.data as { normalizedUtr: string }).normalizedUtr, 'UTR99887766');

  // Scenario 11: Duplicate UTR on another collection rejected with already-exists
  await expectCallableCode(
    httpsCallable(own.fns, 'settleDigitalCollectionUtr')({
      collectionId: 'col_2',
      utr: 'UTR99887766',
      expectedVersion: 1,
    }),
    ['already-exists'],
    'Scenario 11 (duplicate UTR rejected)'
  );

  // Scenario 12: TRUE CONCURRENT UTR settlement race (two simultaneous calls with identical UTR on two collections)
  const raceResults = await Promise.allSettled([
    httpsCallable(sup.fns, 'settleDigitalCollectionUtr')({
      collectionId: 'col_race_a',
      utr: 'UTR-RACE-5555',
      expectedVersion: 1,
    }),
    httpsCallable(own.fns, 'settleDigitalCollectionUtr')({
      collectionId: 'col_race_b',
      utr: 'utr-race-5555',
      expectedVersion: 1,
    }),
  ]);
  const wins = raceResults.filter((r) => r.status === 'fulfilled');
  const losses = raceResults.filter((r) => r.status === 'rejected');
  assert.equal(wins.length, 1, 'Scenario 12: Exactly ONE concurrent UTR settlement must win');
  assert.equal(losses.length, 1, 'Scenario 12: The second concurrent UTR settlement must fail');
});

test('Scenarios 13, 14, 15, 21: Credit settlement, TRUE concurrent ₹800+₹800 vs ₹1,000 balance, over-settlement, deactivated customer, and idempotent retry', async () => {
  await seedBaseEnvironment();

  await adminSetDoc('creditCustomers', 'cust_active', {
    customerId: 'cust_active',
    stationId: STATION_ID,
    displayName: 'ABC Fleet Logistics',
    normalizedName: 'abc fleet logistics',
    isActive: true,
    ledgerVersion: 1,
    cachedOutstandingBalance: 1000,
  });
  await adminSetDoc('creditCustomers', 'cust_inactive', {
    customerId: 'cust_inactive',
    stationId: STATION_ID,
    displayName: 'Suspended Fleet',
    normalizedName: 'suspended fleet',
    isActive: false,
    ledgerVersion: 1,
    cachedOutstandingBalance: 500,
  });
  await adminSetDoc('creditLedger', 'cl_sale_1', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    customerId: 'cust_active',
    customerName: 'ABC Fleet Logistics',
    entryType: 'credit_sale',
    amount: 1000,
    status: 'posted',
    idempotencyKey: 'seed_sale_1',
    recordVersion: 1,
  });

  const boot = await signInAs('kumar.selva.c@gmail.com');
  const sup = await signInAs('sup@durai.in');
  const own = await signInAs('owner@durai.in');

  // Module Guard: Credit Ledger is disabled by default -> postCreditSettlement MUST fail closed!
  await expectCallableCode(
    httpsCallable(sup.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_active',
      customerName: 'ABC Fleet Logistics',
      amount: 100,
      paymentModeName: 'Cash',
      idempotencyKey: 'disabled_credit_mod_1',
    }),
    ['failed-precondition'],
    'Module Guard (postCreditSettlement rejected while creditLedger disabled)'
  );

  // Super Admin enables Credit Ledger via trusted Cloud Function -> credit settlement now allowed
  const enableCreditRes = await httpsCallable(boot.fns, 'updateStationModulesSuperAdminOnly')({
    stationId: STATION_ID,
    modules: { creditLedger: true },
    reason: 'Enable Credit Ledger for fleet billing test',
  });
  assert.equal((enableCreditRes.data as { ok: boolean; modules: Record<string, boolean> }).modules.creditLedger, true);

  // Scenario 15a: Over-settlement (> ₹1,000) blocked
  await expectCallableCode(
    httpsCallable(sup.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_active',
      customerName: 'ABC Fleet Logistics',
      amount: 1500,
      paymentModeName: 'Cash',
      idempotencyKey: 'over_settle_1',
    }),
    ['failed-precondition'],
    'Scenario 15a (over-settlement blocked)'
  );

  // Scenario 15b: Deactivated customer blocked; missing customer rejected with not-found
  await expectCallableCode(
    httpsCallable(sup.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_inactive',
      customerName: 'Suspended Fleet',
      amount: 100,
      paymentModeName: 'Cash',
      idempotencyKey: 'inactive_cust_1',
    }),
    ['failed-precondition'],
    'Scenario 15b (deactivated customer blocked)'
  );
  await expectCallableCode(
    httpsCallable(sup.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_does_not_exist',
      customerName: 'Ghost',
      amount: 100,
      paymentModeName: 'Cash',
      idempotencyKey: 'ghost_cust_1',
    }),
    ['not-found'],
    'Scenario 15c (missing customer rejected)'
  );

  // Scenario 13 & 14: TRUE CONCURRENT ₹800 + ₹800 settlements against ₹1,000 outstanding balance!
  const race = await Promise.allSettled([
    httpsCallable(sup.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_active',
      customerName: 'ABC Fleet Logistics',
      amount: 800,
      paymentModeName: 'UPI',
      utrReference: 'UTR-CRED-A1',
      idempotencyKey: 'race_cred_A',
    }),
    httpsCallable(own.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_active',
      customerName: 'ABC Fleet Logistics',
      amount: 800,
      paymentModeName: 'UPI',
      utrReference: 'UTR-CRED-B2',
      idempotencyKey: 'race_cred_B',
    }),
  ]);
  const succeeded = race.filter((r) => r.status === 'fulfilled');
  const failed = race.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 1, 'Scenario 14: Exactly ONE concurrent ₹800 credit settlement must succeed');
  assert.equal(failed.length, 1, 'Scenario 14: Second concurrent ₹800 credit settlement must fail');

  const winningData = (succeeded[0] as PromiseFulfilledResult<{ data: { remainingOutstanding: number; idempotencyKey: string } }>).value.data;
  assert.equal(winningData.remainingOutstanding, 200, 'Remaining outstanding balance must be exactly ₹200');

  const custAfter = await adminGetDoc('creditCustomers', 'cust_active');
  assert.equal(custAfter?.cachedOutstandingBalance, 200);
  assert.equal(custAfter?.ledgerVersion, 2);

  // Scenario 21: Idempotent retry using the winning key is rejected with already-exists
  const winningKey = race[0].status === 'fulfilled' ? 'race_cred_A' : 'race_cred_B';
  await expectCallableCode(
    httpsCallable(sup.fns, 'postCreditSettlement')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_active',
      customerName: 'ABC Fleet Logistics',
      amount: 100,
      paymentModeName: 'Cash',
      idempotencyKey: winningKey,
    }),
    ['already-exists'],
    'Scenario 21 (idempotent credit settlement retry)'
  );
});

test('Scenarios 16, 17, 18, 22, 24: Daily Closing lifecycle (OPEN->SUBMITTED->CLOSED->VERIFIED), server recomputation, denomination integrity, verifiedSnapshot immutability, historical reopen, and fail-closed client helper', async () => {
  await seedBaseEnvironment();

  // Seed approved source records for TODAY_IST:
  // Fuel sales: 1000 L MS @ 100 = 100,000
  // Digital UPI: 30,000
  // Credit Sale: 10,000
  // Approved Cash Drawer Expense: 5,000
  // Expected Cash = 100,000 - 30,000 - 10,000 - 5,000 = 55,000
  await adminSetDoc('retailNozzleReadings', 'rnr_close_1', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    productCode: 'MS',
    netLitres: 1000,
    salesAmount: 100000,
    status: 'approved',
    locked: true,
    recordVersion: 2,
  });
  await adminSetDoc('collections', 'col_close_upi', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    modeCategory: 'digital',
    paymentChannel: 'upi',
    amount: 30000,
    settlementStatus: 'settled',
    status: 'locked',
    recordVersion: 2,
  });
  await adminSetDoc('creditLedger', 'cl_close_sale', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    customerId: 'cust_1',
    entryType: 'credit_sale',
    amount: 10000,
    status: 'posted',
    recordVersion: 1,
  });
  await adminSetDoc('expenses', 'exp_close_1', {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    categoryName: 'Station Maintenance',
    custodySource: 'cash_drawer',
    modeCategory: 'cash',
    amount: 5000,
    status: 'approved',
    locked: true,
    recordVersion: 2,
  });

  const op = await signInAs('op@durai.in');
  const sup = await signInAs('sup@durai.in');
  const own = await signInAs('owner@durai.in');
  const adm = await signInAs('admin@durai.in');

  // Scenario 16: Operator submits day (OPEN -> SUBMITTED)
  const subRes = await httpsCallable(op.fns, 'transitionDailyClosingState')({
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    targetStatus: 'submitted',
    remarks: 'End of day shift counts submitted',
  });
  assert.equal((subRes.data as { status: string }).status, 'submitted');

  // Closing without cash denomination count MUST fail when expectedCash > 0
  await expectCallableCode(
    httpsCallable(sup.fns, 'transitionDailyClosingState')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      targetStatus: 'closed',
      expectedVersion: 1,
    }),
    ['failed-precondition'],
    'Cannot close day without cash denomination count'
  );

  // Seed a TAMPERED cash denomination record (counts sum to 50,000, stored physicalCashTotal claims 55,000) -> MUST be rejected!
  await adminSetDoc('cashDenominations', `${STATION_ID}_${TODAY_IST}`, {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    counts: { d500: 100, d200: 0, d100: 0, d50: 0, d20: 0, d10: 0, d5: 0, d2: 0, d1: 0, looseCoinsAmount: 0 },
    physicalCashTotal: 55000, // Tampered!
    status: 'submitted',
    recordVersion: 1,
  });
  await expectCallableCode(
    httpsCallable(sup.fns, 'transitionDailyClosingState')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      targetStatus: 'closed',
      expectedVersion: 1,
    }),
    ['failed-precondition'],
    'Tampered cash denomination total rejected by server'
  );

  // Fix denomination record to valid 54,859.57 (109 * 500 + 359.57 loose coins -> diff = -140.43)
  await adminSetDoc('cashDenominations', `${STATION_ID}_${TODAY_IST}`, {
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    counts: { d500: 109, d200: 0, d100: 0, d50: 0, d20: 0, d10: 0, d5: 0, d2: 0, d1: 0, looseCoinsAmount: 359.57 },
    physicalCashTotal: 54859.57,
    status: 'submitted',
    recordVersion: 2,
  });

  // Scenario 17: Supervisor closes day (SUBMITTED -> CLOSED); server independently computes expectedCash=55000, actualCash=54859.57, cashDifference=-140.43
  const closeRes = await httpsCallable(sup.fns, 'transitionDailyClosingState')({
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    targetStatus: 'closed',
    expectedVersion: 1,
  });
  const closeSummary = (closeRes.data as { summary: Record<string, unknown> }).summary;
  assert.equal(closeSummary.computedByServer, true);
  assert.equal(closeSummary.expectedCash, 55000);
  assert.equal(closeSummary.actualCash, 54859.57);
  assert.equal(closeSummary.cashDifference, -140.43);
  assert.ok(typeof closeSummary.sourceRecordDigest === 'string' && closeSummary.sourceRecordDigest.length === 64);

  // SoD: Supervisor who closed CANNOT verify (both role & SoD); Owner verifies (CLOSED -> VERIFIED)
  await expectCallableCode(
    httpsCallable(sup.fns, 'transitionDailyClosingState')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      targetStatus: 'verified',
      expectedVersion: 2,
    }),
    ['permission-denied'],
    'Supervisor cannot verify closed day'
  );
  const verifyRes = await httpsCallable(own.fns, 'transitionDailyClosingState')({
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    targetStatus: 'verified',
    expectedVersion: 2,
  });
  assert.equal((verifyRes.data as { status: string }).status, 'verified');

  const verifiedDoc = await adminGetDoc('dailyClosings', `${STATION_ID}_${TODAY_IST}`);
  assert.ok(verifiedDoc?.verifiedSnapshot, 'Scenario 18: verifiedSnapshot must be captured');
  assert.equal((verifiedDoc?.verifiedSnapshotHistory as unknown[])?.length, 1);

  // Scenario 22c: Stale version on closing rejected
  await expectCallableCode(
    httpsCallable(adm.fns, 'transitionDailyClosingState')({
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      targetStatus: 'open',
      reason: 'Audit correction test',
      expectedVersion: 1,
    }),
    ['aborted'],
    'Scenario 22c (stale dailyClosing version)'
  );

  // Scenario 18: Authorized historical reopen preserves verifiedSnapshot & appends reopenHistory + sets reopenApproved: true
  const reopenRes = await httpsCallable(adm.fns, 'transitionDailyClosingState')({
    stationId: STATION_ID,
    businessDate: TODAY_IST,
    targetStatus: 'open',
    reason: 'Audited bank reconciliation adjustment approved by management',
    expectedVersion: 3,
  });
  assert.equal((reopenRes.data as { status: string }).status, 'open');
  const reopenedDoc = await adminGetDoc('dailyClosings', `${STATION_ID}_${TODAY_IST}`);
  assert.equal(reopenedDoc?.reopenApproved, true);
  assert.ok(reopenedDoc?.verifiedSnapshot, 'verifiedSnapshot must remain preserved after reopen');
  assert.equal((reopenedDoc?.reopenHistory as unknown[])?.length, 1);

  // Also test historical reopen for a past date (PAST_DATE) with no prior closing doc
  const histReopen = await httpsCallable(own.fns, 'transitionDailyClosingState')({
    stationId: STATION_ID,
    businessDate: PAST_DATE,
    targetStatus: 'open',
    reason: 'Audited historical docket correction for 10 Dec 2026',
  });
  assert.equal((histReopen.data as { status: string }).status, 'open');
  const histDoc = await adminGetDoc('dailyClosings', `${STATION_ID}_${PAST_DATE}`);
  assert.equal(histDoc?.reopenApproved, true);

  // Scenario 24: Backend unavailable fail-closed check (nonexistent callable fails closed, never succeeds)
  await expectCallableCode(
    httpsCallable(own.fns, 'nonExistentFinancialCallable')({ stationId: STATION_ID }),
    ['not-found', 'internal', 'unavailable'],
    'Scenario 24 (unavailable backend callable fails closed)'
  );
});
