/**
 * FuelVision 360 — DURAI ENERGY FUELS
 * Trusted Backend Authorization & Atomic Financial Mutation Cloud Functions
 *
 * Security Invariants:
 * 1. Never trusts client-supplied role, uid, or permission flags.
 * 2. Always resolves caller identity from Firebase Auth ID token + authoritative Firestore /users/{uid} record.
 * 3. Synchronizes server-managed Firebase Auth custom claims on role change/revocation.
 * 4. Executes sensitive financial mutations inside atomic Firestore runTransaction() blocks with
 *    optimistic concurrency (recordVersion), deterministic idempotency keys, and immutable audit logs.
 */

import * as admin from 'firebase-admin';
import { FieldValue, getFirestore, type Transaction } from 'firebase-admin/firestore';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';

setGlobalOptions({ region: 'us-central1' });
admin.initializeApp();
const FIRESTORE_DATABASE_ID =
  process.env.FIRESTORE_DATABASE_ID || 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c';
const db = getFirestore(admin.app(), FIRESTORE_DATABASE_ID);
const BOOTSTRAPPED_SUPER_ADMIN_EMAIL = 'kumar.selva.c@gmail.com';

const KNOWN_MODULE_KEYS = [
  'dashboard',
  'retail',
  'tankStock',
  'collections',
  'creditLedger',
  'cashDenominations',
  'expenses',
  'dailySummary',
  'reports',
  'lubricants',
] as const;

const DEFAULT_SERVER_MODULE_CONFIG: Record<(typeof KNOWN_MODULE_KEYS)[number], boolean> = {
  dashboard: true,
  retail: true,
  tankStock: true,
  collections: true,
  creditLedger: false,
  cashDenominations: true,
  expenses: true,
  dailySummary: true,
  reports: true,
  lubricants: false,
};

type UserRole = 'shift_operator' | 'supervisor_manager' | 'owner' | 'admin' | 'super_admin';

interface ResolvedCaller {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  stationId: string;
  active: boolean;
}

function normalizeRole(raw?: string): UserRole {
  const cleaned = (raw || '').trim().toLowerCase();
  if (cleaned === 'super_admin') return 'super_admin';
  if (cleaned === 'admin') return 'admin';
  if (cleaned === 'owner') return 'owner';
  if (cleaned === 'supervisor_manager' || cleaned === 'supervisor' || cleaned === 'manager') {
    return 'supervisor_manager';
  }
  return 'shift_operator';
}

function normalizeUtr(raw?: string): string {
  return (raw || '').trim().replace(/\s+/g, '').toUpperCase();
}

async function resolveVerifiedCaller(request: CallableRequest): Promise<ResolvedCaller> {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Authentication required.');
  }
  const email = (request.auth.token.email as string | undefined) || '';
  const emailVerified = request.auth.token.email_verified === true;
  if (!emailVerified) {
    throw new HttpsError('permission-denied', 'Verified email address required.');
  }

  const uid = request.auth.uid;
  const userSnap = await db.collection('users').doc(uid).get();
  if (email.trim().toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase()) {
    const data = userSnap.exists ? userSnap.data() : undefined;
    if (data && data.active !== true) {
      throw new HttpsError('permission-denied', 'Account is deactivated.');
    }
    return {
      uid,
      email,
      displayName: (data?.displayName as string) || email,
      role: 'super_admin',
      stationId: (data?.stationId as string) || 'station-main',
      active: true,
    };
  }

  if (!userSnap.exists) {
    throw new HttpsError('permission-denied', 'No authoritative user profile found.');
  }
  const data = userSnap.data()!;
  if (data.active !== true) {
    throw new HttpsError('permission-denied', 'Account is deactivated.');
  }

  return {
    uid,
    email,
    displayName: (data.displayName as string) || email,
    role: normalizeRole(data.role as string),
    stationId: (data.stationId as string) || 'station-main',
    active: true,
  };
}

function requireRoles(caller: ResolvedCaller, allowed: UserRole[], operationName: string): void {
  if (!allowed.includes(caller.role)) {
    throw new HttpsError(
      'permission-denied',
      `Role "${caller.role}" is not authorized to perform "${operationName}".`
    );
  }
}

function assertStationScope(caller: ResolvedCaller, stationId: string): void {
  if (!stationId || stationId !== caller.stationId) {
    throw new HttpsError('permission-denied', 'Cross-station access denied.');
  }
}

function writeAuditInTx(
  tx: Transaction,
  params: {
    stationId: string;
    entityType: string;
    entityId: string;
    operation: string;
    businessDate?: string;
    summary: string;
    caller: ResolvedCaller;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    reason?: string;
    statusBefore?: string;
    statusAfter?: string;
    recordVersion?: number;
    idempotencyKey?: string;
  }
): string {
  const auditRef = db.collection('auditLogs').doc();
  const now = FieldValue.serverTimestamp();
  tx.set(auditRef, {
    auditId: auditRef.id,
    stationId: params.stationId,
    action: params.operation,
    operation: params.operation,
    entityType: params.entityType,
    entityId: params.entityId,
    ...(params.businessDate ? { businessDate: params.businessDate } : {}),
    summary: params.summary.slice(0, 300),
    actorUid: params.caller.uid,
    actorName: params.caller.displayName,
    actorRole: params.caller.role,
    createdAt: now,
    serverTimestamp: now,
    before: params.before ?? null,
    after: params.after ?? null,
    ...(params.reason ? { reason: params.reason.slice(0, 300) } : {}),
    ...(params.statusBefore ? { statusBefore: params.statusBefore } : {}),
    ...(params.statusAfter ? { statusAfter: params.statusAfter } : {}),
    ...(typeof params.recordVersion === 'number' ? { recordVersion: params.recordVersion } : {}),
    ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
    sourceScreen: 'cloud_function',
    auditSource: 'server_function',
  });
  return auditRef.id;
}

import * as crypto from 'node:crypto';

function getStationTodayISO(timeZone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  }
}

function toPaise(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100);
}

function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

function assertNotSelfApproval(
  caller: ResolvedCaller,
  creatorUid: string,
  emergencySelfApproval?: boolean,
  emergencySelfApprovalReason?: string,
  actionLabel = 'approve this record'
): void {
  if (!creatorUid || creatorUid !== caller.uid) return;
  if (
    caller.role === 'super_admin' &&
    emergencySelfApproval === true &&
    typeof emergencySelfApprovalReason === 'string' &&
    emergencySelfApprovalReason.trim().length >= 10
  ) {
    return;
  }
  throw new HttpsError(
    'permission-denied',
    `Separation of duties: cannot self-${actionLabel}. Super Admin emergency self-approval requires explicit override flag and reason (>= 10 characters).`
  );
}

/**
 * DEFECT 2 FIX: Authoritative business-date check in station timezone.
 * Rejects closed/verified days AND previous dates lacking an explicit authorized reopen window (`reopenApproved === true`).
 */
async function assertBusinessDayOpenInTx(
  tx: Transaction,
  stationId: string,
  businessDate: string
): Promise<void> {
  const closingRef = db.collection('dailyClosings').doc(`${stationId}_${businessDate}`);
  const cfgRef = db.collection('stationConfig').doc(stationId);
  const [closingSnap, cfgSnap] = await Promise.all([tx.get(closingRef), tx.get(cfgRef)]);
  const cfg = cfgSnap.exists ? cfgSnap.data() : undefined;
  const stationTz = (cfg?.timeZone as string) || 'Asia/Kolkata';
  const allowFutureDates = cfg?.allowFutureDates === true;
  const stationToday = getStationTodayISO(stationTz);

  if (closingSnap.exists) {
    const status = closingSnap.data()?.status;
    if (status === 'closed' || status === 'verified') {
      throw new HttpsError(
        'failed-precondition',
        `Business day ${businessDate} is ${String(status).toUpperCase()} and read-only. Authorized reopening is required first.`
      );
    }
  }

  if (businessDate < stationToday) {
    const reopened =
      closingSnap.exists &&
      closingSnap.data()?.status === 'open' &&
      closingSnap.data()?.reopenApproved === true;
    if (!reopened) {
      throw new HttpsError(
        'failed-precondition',
        `Previous business date ${businessDate} (station today: ${stationToday}) is read-only. An Owner/Admin/Super Admin must open an audited historical correction window first.`
      );
    }
  }

  if (businessDate > stationToday && !allowFutureDates) {
    throw new HttpsError(
      'failed-precondition',
      `Future business date ${businessDate} is not permitted unless allowFutureDates is enabled in Station Configuration.`
    );
  }
}

/**
 * 1. Authoritative Custom Claims Sync & Role Revocation Trigger
 * Keeps Firebase Auth custom claims synchronized with /users/{uid} and revokes refresh tokens on deactivation/demotion.
 */
export const syncUserRoleClaims = onDocumentWritten(
  { document: 'users/{userId}', database: FIRESTORE_DATABASE_ID },
  async (event) => {
    const userId = event.params.userId;
    const after = event.data?.after.exists ? event.data.after.data() : null;
    const before = event.data?.before.exists ? event.data.before.data() : null;

    try {
      if (!after || after.active !== true) {
        await admin.auth().setCustomUserClaims(userId, { role: 'revoked', active: false, stationId: '' });
        await admin.auth().revokeRefreshTokens(userId);
        return;
      }

      const isBootstrap =
        typeof after.email === 'string' &&
        after.email.trim().toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase();
      const nextRole = isBootstrap ? 'super_admin' : normalizeRole(after.role as string);
      const nextStation = (after.stationId as string) || 'station-main';
      await admin.auth().setCustomUserClaims(userId, {
        role: nextRole,
        active: true,
        stationId: nextStation,
      });

      // Revoke refresh tokens whenever role changes so stale client claims expire immediately
      if (before && normalizeRole(before.role as string) !== nextRole) {
        await admin.auth().revokeRefreshTokens(userId);
      }
    } catch (err: unknown) {
      const code = String((err as { code?: string })?.code || '');
      if (code === 'auth/user-not-found') {
        return;
      }
      throw err;
    }
  }
);

/**
 * 2. Trusted Role Assignment (Prevents Admin -> Super Admin Privilege Escalation + Immediate Token Revocation)
 */
export const assignStaffUserRole = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  requireRoles(caller, ['admin', 'super_admin'], 'assignStaffUserRole');

  const { targetUid, targetRole, active, displayName, reason } = request.data as {
    targetUid: string;
    targetRole: UserRole;
    active: boolean;
    displayName?: string;
    reason?: string;
  };
  const VALID_ROLES: readonly UserRole[] = [
    'shift_operator',
    'supervisor_manager',
    'owner',
    'admin',
    'super_admin',
  ];
  if (
    !targetUid ||
    typeof targetUid !== 'string' ||
    !targetRole ||
    typeof targetRole !== 'string' ||
    !VALID_ROLES.includes(targetRole.trim().toLowerCase() as UserRole) ||
    typeof active !== 'boolean'
  ) {
    throw new HttpsError(
      'invalid-argument',
      'Valid targetUid, explicit targetRole, and boolean active flag are required.'
    );
  }

  const normalizedTarget = normalizeRole(targetRole);
  const targetRef = db.collection('users').doc(targetUid);
  let shouldRevoke = false;
  let targetStationId = caller.stationId;

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(targetRef);
    if (!snap.exists) {
      throw new HttpsError('not-found', 'Target user profile does not exist.');
    }
    const existing = snap.data()!;
    targetStationId = existing.stationId as string;
    assertStationScope(caller, targetStationId);
    const existingRole = normalizeRole(existing.role as string);

    // STRICT PRIVILEGE ESCALATION GUARD (Separate security safeguard for Super Admin identity)
    if ((normalizedTarget === 'super_admin' || existingRole === 'super_admin') && caller.role !== 'super_admin') {
      throw new HttpsError(
        'permission-denied',
        'Admin cannot grant, modify, or revoke Super Admin privileges.'
      );
    }

    // Prevent accidental total station lockout: a Super Admin cannot self-deactivate if no other active Super Admin exists
    if (targetUid === caller.uid && active === false) {
      const otherAdminsSnap = await tx.get(
        db
          .collection('users')
          .where('stationId', '==', targetStationId)
          .where('role', '==', 'super_admin')
          .where('active', '==', true)
      );
      const otherActiveSuperAdmins = otherAdminsSnap.docs.filter((d) => d.id !== caller.uid);
      if (otherActiveSuperAdmins.length === 0) {
        throw new HttpsError(
          'failed-precondition',
          'Cannot self-deactivate the sole active Super Admin. Assign another active Super Admin first.'
        );
      }
    }

    shouldRevoke = !active || existingRole !== normalizedTarget || existing.active !== active;

    tx.update(targetRef, {
      ...(displayName ? { displayName: String(displayName).trim().slice(0, 100) } : {}),
      role: normalizedTarget,
      active: Boolean(active),
      updatedAt: FieldValue.serverTimestamp(),
    });

    writeAuditInTx(tx, {
      stationId: caller.stationId,
      entityType: 'user',
      entityId: targetUid,
      operation: 'assign_user_role',
      summary: `Role changed from ${existingRole} to ${normalizedTarget} (active=${Boolean(active)})`,
      caller,
      before: { role: existingRole, active: existing.active },
      after: { role: normalizedTarget, active: Boolean(active) },
      reason: reason || 'Role administration',
    });
  });

  // Immediately update custom claims and revoke refresh tokens on deactivation or role change
  if (!active) {
    await admin.auth().setCustomUserClaims(targetUid, { role: 'revoked', active: false, stationId: '' });
    await admin.auth().revokeRefreshTokens(targetUid);
  } else if (shouldRevoke) {
    await admin.auth().setCustomUserClaims(targetUid, {
      role: normalizedTarget,
      active: true,
      stationId: targetStationId,
    });
    await admin.auth().revokeRefreshTokens(targetUid);
  }

  return { ok: true, revokedTokens: shouldRevoke };
});

/**
 * 3. Trusted Retail Shift Approval / Exceptional Unlock
 * Independently recalculates nozzle-level & parent totals inside the transaction, enforces SoD & business-date rules.
 */
export const transitionRetailShiftState = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  const {
    transactionId,
    targetStatus,
    expectedVersion,
    reason,
    isExceptionalUnlock,
    emergencySelfApproval,
    emergencySelfApprovalReason,
  } = request.data as {
    transactionId: string;
    targetStatus: 'draft' | 'submitted' | 'approved';
    expectedVersion?: number;
    reason?: string;
    isExceptionalUnlock?: boolean;
    emergencySelfApproval?: boolean;
    emergencySelfApprovalReason?: string;
  };

  if (
    !transactionId ||
    typeof transactionId !== 'string' ||
    !['draft', 'submitted', 'approved'].includes(targetStatus)
  ) {
    throw new HttpsError('invalid-argument', 'Valid transactionId and targetStatus (draft|submitted|approved) are required.');
  }

  const txRef = db.collection('retailTransactions').doc(transactionId);
  const readingsQuery = db.collection('retailNozzleReadings').where('transactionId', '==', transactionId);

  await db.runTransaction(async (tx) => {
    const [snap, readingsSnap] = await Promise.all([tx.get(txRef), tx.get(readingsQuery)]);
    if (!snap.exists) throw new HttpsError('not-found', 'Retail shift not found.');
    const cur = snap.data()!;
    assertStationScope(caller, cur.stationId as string);
    await assertBusinessDayOpenInTx(tx, cur.stationId as string, cur.businessDate as string);

    const serverVersion = typeof cur.recordVersion === 'number' ? cur.recordVersion : 1;
    if (typeof expectedVersion === 'number' && expectedVersion !== serverVersion) {
      throw new HttpsError(
        'aborted',
        `Concurrency conflict: expected version ${expectedVersion}, server is ${serverVersion}.`
      );
    }

    if ((targetStatus === 'submitted' || targetStatus === 'approved') && readingsSnap.empty) {
      throw new HttpsError('failed-precondition', 'Cannot submit or approve a retail shift with zero nozzle readings.');
    }

    const isLocked = cur.status === 'approved' || cur.locked === true;
    if (isLocked) {
      if (!isExceptionalUnlock || targetStatus !== 'draft') {
        throw new HttpsError('failed-precondition', 'Approved shifts are hard-locked.');
      }
      requireRoles(caller, ['owner', 'admin', 'super_admin'], 'unlockApprovedRetailShift');
      if (!reason || reason.trim().length < 5) {
        throw new HttpsError('invalid-argument', 'Mandatory reason required for exceptional unlock.');
      }
    } else if (targetStatus === 'approved') {
      requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'approveRetailShift');
      if (cur.status !== 'submitted') {
        throw new HttpsError('failed-precondition', 'Only SUBMITTED shifts can be approved.');
      }
      assertNotSelfApproval(
        caller,
        String(cur.createdBy || ''),
        emergencySelfApproval,
        emergencySelfApprovalReason,
        'approve a retail shift'
      );
    } else if (cur.status === 'submitted' && targetStatus === 'draft') {
      requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'returnRetailShiftForCorrection');
      if (!reason || reason.trim().length < 3) {
        throw new HttpsError('invalid-argument', 'Mandatory reason (>= 3 chars) required when returning a submitted shift.');
      }
    } else if (cur.status === 'draft' && targetStatus === 'submitted') {
      // Any active staff role may submit a draft shift
    } else if (!(cur.status === 'draft' && targetStatus === 'draft')) {
      throw new HttpsError('failed-precondition', `Invalid retail shift transition: ${cur.status} -> ${targetStatus}.`);
    }

    // Independent backend recalculation of every nozzle reading & parent totals (Section 5.2)
    let totalMsLitres = 0;
    let totalMsAmountPaise = 0;
    let totalHsdLitres = 0;
    let totalHsdAmountPaise = 0;

    for (const rDoc of readingsSnap.docs) {
      const r = rDoc.data();
      const open = Number(r.openingReading);
      const close = Number(r.closingReading);
      const testQty = Number(r.testingQty) || 0;
      const rate = Number(r.sellingRate);
      const isRollover = r.isRollover === true;
      const meterCap = Number(r.meterCapacity) || 999999.99;

      if (!Number.isFinite(open) || !Number.isFinite(close) || open < 0 || close < 0 || testQty < 0) {
        throw new HttpsError('invalid-argument', `Invalid meter numbers on nozzle ${r.nozzleNumber || rDoc.id}.`);
      }
      if (!isRollover && close < open) {
        throw new HttpsError('invalid-argument', `Closing reading < opening reading on nozzle ${r.nozzleNumber || rDoc.id}.`);
      }
      if (!(rate > 0)) {
        throw new HttpsError('invalid-argument', `Missing or non-positive selling rate on nozzle ${r.nozzleNumber || rDoc.id}.`);
      }
      const gross = isRollover ? (meterCap - open) + close : close - open;
      if (testQty > gross + 0.0001) {
        throw new HttpsError('invalid-argument', `Testing quantity exceeds gross dispensed on nozzle ${r.nozzleNumber || rDoc.id}.`);
      }
      const net = Math.round((gross - testQty) * 1000) / 1000;
      const amtPaise = Math.round(net * toPaise(rate));

      if (r.productCode === 'MS') {
        totalMsLitres = Math.round((totalMsLitres + net) * 1000) / 1000;
        totalMsAmountPaise += amtPaise;
      } else {
        totalHsdLitres = Math.round((totalHsdLitres + net) * 1000) / 1000;
        totalHsdAmountPaise += amtPaise;
      }

      tx.update(rDoc.ref, {
        grossDispensedLitres: Math.round(gross * 1000) / 1000,
        netLitres: net,
        salesAmount: fromPaise(amtPaise),
        status: targetStatus,
        locked: targetStatus === 'approved',
        recordVersion: serverVersion + 1,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: caller.uid,
      });
    }

    const totalLitres = Math.round((totalMsLitres + totalHsdLitres) * 1000) / 1000;
    const totalAmount = fromPaise(totalMsAmountPaise + totalHsdAmountPaise);
    const nextVersion = serverVersion + 1;
    const nextLocked = targetStatus === 'approved';
    const now = FieldValue.serverTimestamp();
    const approvalRef = nextLocked ? `apr_${Date.now()}` : (cur.approvalReference as string) || '';
    const existingUnlockHistory = Array.isArray(cur.unlockHistory) ? cur.unlockHistory : [];
    const nextUnlockHistory = isExceptionalUnlock
      ? [
          ...existingUnlockHistory,
          {
            unlockReference: `unl_${Date.now()}`,
            reason: String(reason || '').trim().slice(0, 300),
            actorUid: caller.uid,
            actorName: caller.displayName,
            actorRole: caller.role,
            timestamp: new Date().toISOString(),
            originalApprovalReference: cur.approvalReference || '',
            beforeValues: {
              status: cur.status,
              totalLitres: cur.totalLitres,
              totalAmount: cur.totalAmount,
            },
          },
        ]
      : existingUnlockHistory;

    tx.update(txRef, {
      status: targetStatus,
      locked: nextLocked,
      totalMsLitres,
      totalMsAmount: fromPaise(totalMsAmountPaise),
      totalHsdLitres,
      totalHsdAmount: fromPaise(totalHsdAmountPaise),
      totalLitres,
      totalAmount,
      readingCount: readingsSnap.size,
      recordVersion: nextVersion,
      approvalReference: approvalRef,
      unlockHistory: nextUnlockHistory,
      ...(nextLocked ? { approvedBy: caller.uid, approvedByName: caller.displayName, approvedAt: now } : {}),
      ...(emergencySelfApproval ? { emergencySelfApproval: true, emergencySelfApprovalReason: String(emergencySelfApprovalReason || '').trim().slice(0, 300) } : {}),
      updatedAt: now,
      updatedBy: caller.uid,
    });

    writeAuditInTx(tx, {
      stationId: caller.stationId,
      entityType: 'retailTransaction',
      entityId: transactionId,
      operation: isExceptionalUnlock ? 'unlock_retail_shift' : `retail_shift_${targetStatus}`,
      businessDate: cur.businessDate as string,
      summary: `Retail shift ${transactionId} transitioned ${cur.status} -> ${targetStatus} (Server recomputed: ${totalLitres} L, ₹${totalAmount})`,
      caller,
      statusBefore: cur.status as string,
      statusAfter: targetStatus,
      reason: emergencySelfApproval ? `[EMERGENCY SELF-APPROVAL] ${emergencySelfApprovalReason}` : reason,
      recordVersion: nextVersion,
    });
  });

  return { ok: true };
});

/**
 * 4. Atomic Idempotent UTR Payment Settlement
 */
export const settleDigitalCollectionUtr = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'settleDigitalCollectionUtr');

  const { collectionId, utr, expectedVersion } = request.data as {
    collectionId: string;
    utr: string;
    expectedVersion?: number;
  };
  const normUtr = normalizeUtr(utr);
  if (!collectionId || typeof collectionId !== 'string' || normUtr.length < 4 || normUtr.length > 64) {
    throw new HttpsError('invalid-argument', 'collectionId and valid UTR (4–64 chars) are required.');
  }

  const colRef = db.collection('collections').doc(collectionId);
  const utrRef = db.collection('utrRegistry').doc(`${caller.stationId}_${normUtr}`);

  await db.runTransaction(async (tx) => {
    const [colSnap, utrSnap] = await Promise.all([tx.get(colRef), tx.get(utrRef)]);
    if (!colSnap.exists) throw new HttpsError('not-found', 'Collection entry not found.');
    const cur = colSnap.data()!;
    assertStationScope(caller, cur.stationId as string);
    await assertBusinessDayOpenInTx(tx, cur.stationId as string, cur.businessDate as string);

    if (cur.modeCategory !== 'digital') {
      throw new HttpsError('failed-precondition', 'Only digital payment collections can be settled with a bank UTR.');
    }
    if (cur.status === 'reversed' || cur.settlementStatus === 'reversed') {
      throw new HttpsError('failed-precondition', 'Cannot settle a reversed payment collection.');
    }
    if (cur.settlementStatus === 'settled') {
      throw new HttpsError('already-exists', 'Payment has already been settled.');
    }
    if (utrSnap.exists) {
      throw new HttpsError('already-exists', `Duplicate UTR blocked: ${normUtr} is already settled.`);
    }
    const serverVersion = typeof cur.recordVersion === 'number' ? cur.recordVersion : 1;
    if (typeof expectedVersion === 'number' && expectedVersion !== serverVersion) {
      throw new HttpsError('aborted', 'Concurrency conflict: reload payment record.');
    }

    const now = FieldValue.serverTimestamp();
    const nextVersion = serverVersion + 1;

    tx.update(colRef, {
      settlementStatus: 'settled',
      bankSettlementRef: normUtr,
      normalizedUtr: normUtr,
      status: 'locked',
      locked: true,
      settledBy: caller.uid,
      settledByRole: caller.role,
      settledAt: now,
      recordVersion: nextVersion,
      updatedAt: now,
      updatedBy: caller.uid,
    });

    tx.set(utrRef, {
      stationId: caller.stationId,
      normalizedUtr: normUtr,
      entityType: 'collection',
      entityId: collectionId,
      amount: cur.amount,
      businessDate: cur.businessDate,
      settledBy: caller.uid,
      settledByRole: caller.role,
      createdAt: now,
    });

    writeAuditInTx(tx, {
      stationId: caller.stationId,
      entityType: 'collection',
      entityId: collectionId,
      operation: 'settle_collection_utr',
      businessDate: cur.businessDate as string,
      summary: `Settled payment ${collectionId} (₹${cur.amount}) with UTR ${normUtr}`,
      caller,
      statusBefore: cur.settlementStatus as string,
      statusAfter: 'settled',
      recordVersion: nextVersion,
      idempotencyKey: `utr_${caller.stationId}_${normUtr}`,
    });
  });

  return { ok: true, normalizedUtr: normUtr };
});

/**
 * 5. Super Admin-ONLY Module Toggles (H. Modules Guard)
 * Preserves existing unrelated module flags and stationConfig settings atomically.
 * Idempotent: retries with the same idempotencyKey or unchanged module flags succeed
 * without bumping configVersion or creating duplicate audit entries.
 */
export const updateStationModulesSuperAdminOnly = onCall(
  { region: 'us-central1' },
  async (request) => {
    const caller = await resolveVerifiedCaller(request);
    // STRICT EXCLUSION: Admin is explicitly NOT allowed here — Super Admin ONLY
    requireRoles(caller, ['super_admin'], 'updateStationModulesSuperAdminOnly');

    const { stationId, modules, reason, idempotencyKey } = (request.data || {}) as {
      stationId?: string;
      modules?: Record<string, boolean>;
      reason?: string;
      idempotencyKey?: string;
    };
    if (!stationId || typeof stationId !== 'string' || !stationId.trim()) {
      throw new HttpsError('invalid-argument', 'A valid stationId is required.');
    }
    const cleanStationId = stationId.trim();
    assertStationScope(caller, cleanStationId);
    if (
      !modules ||
      typeof modules !== 'object' ||
      Array.isArray(modules) ||
      Object.keys(modules).length === 0
    ) {
      throw new HttpsError('invalid-argument', 'modules must be a non-empty map of boolean flags.');
    }

    const allowedKeySet = new Set<string>(KNOWN_MODULE_KEYS);
    for (const [k, v] of Object.entries(modules)) {
      if (!allowedKeySet.has(k)) {
        throw new HttpsError('invalid-argument', `Unknown module key "${k}".`);
      }
      if (typeof v !== 'boolean') {
        throw new HttpsError('invalid-argument', `Module "${k}" must have a boolean value.`);
      }
    }

    const cleanIdempotencyKey =
      typeof idempotencyKey === 'string' && idempotencyKey.trim().length > 0
        ? idempotencyKey.trim().slice(0, 120)
        : undefined;

    const cfgRef = db.collection('stationConfig').doc(cleanStationId);
    let savedModules: Record<string, boolean> = {};
    let savedVersion = 1;
    let unchanged = false;
    let changedKeys: string[] = [];

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(cfgRef);
      const cur = snap.exists ? snap.data() : undefined;
      const existingModules =
        cur?.modules && typeof cur.modules === 'object'
          ? (cur.modules as Record<string, unknown>)
          : {};

      const existingNormalized: Record<string, boolean> = {};
      const mergedModules: Record<string, boolean> = {};
      let existingHasAllExplicitKeys = snap.exists;

      for (const key of KNOWN_MODULE_KEYS) {
        const hasExistingBool = typeof existingModules[key] === 'boolean';
        if (!hasExistingBool) {
          existingHasAllExplicitKeys = false;
        }
        const currentVal = hasExistingBool
          ? (existingModules[key] as boolean)
          : DEFAULT_SERVER_MODULE_CONFIG[key];
        existingNormalized[key] = currentVal;
        mergedModules[key] = typeof modules[key] === 'boolean' ? modules[key] : currentVal;
      }

      const curVersion = typeof cur?.configVersion === 'number' ? cur.configVersion : 0;
      const diffKeys = KNOWN_MODULE_KEYS.filter((k) => mergedModules[k] !== existingNormalized[k]);

      // Idempotency guard: if this exact request key was already applied OR no module value changed
      // on an already-normalized stationConfig doc, return cleanly without duplicate audit logs.
      if (
        snap.exists &&
        ((cleanIdempotencyKey && cur?.lastModulesIdempotencyKey === cleanIdempotencyKey) ||
          (existingHasAllExplicitKeys && diffKeys.length === 0))
      ) {
        savedModules = existingNormalized;
        savedVersion = curVersion || 1;
        unchanged = true;
        changedKeys = [];
        return;
      }

      const nextVersion = curVersion + 1;
      savedModules = mergedModules;
      savedVersion = nextVersion;
      unchanged = false;
      changedKeys = [...diffKeys];

      const baseFields = snap.exists
        ? {}
        : {
            currency: 'INR',
            currencySymbol: '₹',
            dateFormat: 'DD-MM-YYYY',
            timeZone: 'Asia/Kolkata',
            pettyCashFloatAmount: 5000,
            defaultMeterCapacity: 999999.99,
          };

      tx.set(
        cfgRef,
        {
          ...baseFields,
          stationId: cleanStationId,
          modules: mergedModules,
          configVersion: nextVersion,
          ...(cleanIdempotencyKey ? { lastModulesIdempotencyKey: cleanIdempotencyKey } : {}),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: caller.uid,
        },
        { merge: true }
      );

      const changeSummary =
        diffKeys.length > 0
          ? diffKeys.map((k) => `${k}=${mergedModules[k]}`).join(', ')
          : 'normalized module defaults';

      writeAuditInTx(tx, {
        stationId: cleanStationId,
        entityType: 'stationConfig',
        entityId: cleanStationId,
        operation: 'update_station_modules',
        summary: `Super Admin updated H. Modules (v${nextVersion}): ${changeSummary}`,
        caller,
        before: existingModules as Record<string, unknown>,
        after: mergedModules,
        reason: reason || 'Module toggle change',
        recordVersion: nextVersion,
        idempotencyKey: cleanIdempotencyKey,
      });
    });

    return {
      ok: true,
      modules: savedModules,
      configVersion: savedVersion,
      unchanged,
      changedKeys,
    };
  }
);

/**
 * 6. Trusted Daily Closing State Machine (OPEN -> SUBMITTED -> CLOSED -> VERIFIED)
 * DEFECT 4 FIX: Independently queries and recomputes ALL financial totals from APPROVED Firestore
 * source records inside the transaction. Never trusts client-provided summary payloads.
 * Also supports authorized historical reopen (setting reopenApproved = true) preserving verifiedSnapshot.
 */
export const transitionDailyClosingState = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  const {
    stationId,
    businessDate,
    targetStatus,
    remarks,
    reason,
    expectedVersion,
    emergencySelfApproval,
    emergencySelfApprovalReason,
  } = request.data as {
    stationId: string;
    businessDate: string;
    targetStatus: 'open' | 'submitted' | 'closed' | 'verified';
    remarks?: string;
    reason?: string;
    expectedVersion?: number;
    emergencySelfApproval?: boolean;
    emergencySelfApprovalReason?: string;
  };

  assertStationScope(caller, stationId);
  if (!businessDate || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new HttpsError('invalid-argument', 'Valid YYYY-MM-DD businessDate is required.');
  }
  if (!['open', 'submitted', 'closed', 'verified'].includes(targetStatus)) {
    throw new HttpsError('invalid-argument', 'Valid targetStatus (open|submitted|closed|verified) is required.');
  }

  const closingId = `${stationId}_${businessDate}`;
  const closingRef = db.collection('dailyClosings').doc(closingId);
  const cfgRef = db.collection('stationConfig').doc(stationId);

  const readingsQ = db.collection('retailNozzleReadings').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const collectionsQ = db.collection('collections').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const creditQ = db.collection('creditLedger').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const expensesQ = db.collection('expenses').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const denomQ = db.collection('cashDenominations').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const pettyQ = db.collection('pettyCashMovements').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const lubeTxQ = db.collection('lubricantTransactions').where('stationId', '==', stationId).where('businessDate', '==', businessDate);
  const lube2TQ = db.collection('lubricant2TMeterReadings').where('stationId', '==', stationId).where('businessDate', '==', businessDate);

  let computedSummary: Record<string, unknown> = {};

  await db.runTransaction(async (tx) => {
    const [
      snap,
      cfgSnap,
      readingsSnap,
      collectionsSnap,
      creditSnap,
      expensesSnap,
      denomSnap,
      pettySnap,
      lubeTxSnap,
      lube2TSnap,
    ] = await Promise.all([
      tx.get(closingRef),
      tx.get(cfgRef),
      tx.get(readingsQ),
      tx.get(collectionsQ),
      tx.get(creditQ),
      tx.get(expensesQ),
      tx.get(denomQ),
      tx.get(pettyQ),
      tx.get(lubeTxQ),
      tx.get(lube2TQ),
    ]);

    const cur = snap.exists ? snap.data()! : null;
    const currentStatus = (cur?.status as string) || 'open';
    const cfg = cfgSnap.exists ? cfgSnap.data() : undefined;
    const stationTz = (cfg?.timeZone as string) || 'Asia/Kolkata';
    const stationToday = getStationTodayISO(stationTz);

    const serverVersion = typeof cur?.recordVersion === 'number' ? cur.recordVersion : 0;
    if (cur && typeof expectedVersion === 'number' && expectedVersion !== serverVersion) {
      throw new HttpsError(
        'aborted',
        `Concurrency conflict: expected version ${expectedVersion}, server is ${serverVersion}.`
      );
    }

    const isHistoricalReopen =
      targetStatus === 'open' &&
      (currentStatus === 'closed' || currentStatus === 'verified' || (!cur && businessDate < stationToday));

    // Strict state machine — NO skipping
    if (targetStatus === 'submitted') {
      if (currentStatus !== 'open') {
        throw new HttpsError('failed-precondition', `Cannot submit day from status "${currentStatus}".`);
      }
      if (businessDate < stationToday && !(cur?.reopenApproved === true)) {
        throw new HttpsError('failed-precondition', `Previous business date ${businessDate} requires authorized historical reopen first.`);
      }
    } else if (targetStatus === 'closed') {
      requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'closeBusinessDay');
      if (currentStatus !== 'submitted') {
        throw new HttpsError(
          'failed-precondition',
          `Strict closing lifecycle: business day must be SUBMITTED before CLOSED (current: "${currentStatus}").`
        );
      }
      const submitter = (cur?.submittedBy as string) || (cur?.createdBy as string) || '';
      assertNotSelfApproval(caller, submitter, emergencySelfApproval, emergencySelfApprovalReason, 'close the business day');
    } else if (targetStatus === 'verified') {
      requireRoles(caller, ['owner', 'admin', 'super_admin'], 'verifyBusinessDay');
      if (currentStatus !== 'closed') {
        throw new HttpsError(
          'failed-precondition',
          `Strict closing lifecycle: business day must be CLOSED before VERIFIED (current: "${currentStatus}").`
        );
      }
      const closer = (cur?.closedBy as string) || '';
      assertNotSelfApproval(caller, closer, emergencySelfApproval, emergencySelfApprovalReason, 'verify the business day');
    } else if (targetStatus === 'open') {
      if (currentStatus === 'submitted') {
        requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'returnSubmittedDay');
      } else if (isHistoricalReopen) {
        requireRoles(caller, ['owner', 'admin', 'super_admin'], 'reopenBusinessDay');
        if (!reason || reason.trim().length < 5) {
          throw new HttpsError('invalid-argument', 'Mandatory reason (>= 5 characters) required to reopen a closed/verified/historical day.');
        }
      }
    }

    // INDEPENDENT SERVER RECOMPUTATION FROM APPROVED SOURCE RECORDS (Integer Paise)
    const digestItems: string[] = [];
    let msLitres = 0;
    let msAmountPaise = 0;
    let hsdLitres = 0;
    let hsdAmountPaise = 0;
    for (const d of readingsSnap.docs) {
      const r = d.data();
      if (r.status !== 'approved' && r.locked !== true) continue;
      digestItems.push(`r:${d.id}:v${r.recordVersion ?? 1}`);
      const net = Number(r.netLitres) || 0;
      const amtPaise = toPaise(Number(r.salesAmount) || 0);
      if (r.productCode === 'MS') {
        msLitres = Math.round((msLitres + net) * 1000) / 1000;
        msAmountPaise += amtPaise;
      } else {
        hsdLitres = Math.round((hsdLitres + net) * 1000) / 1000;
        hsdAmountPaise += amtPaise;
      }
    }
    const fuelSalesPaise = msAmountPaise + hsdAmountPaise;

    let cashTotalPaise = 0;
    let digitalTotalPaise = 0;
    let upiTotalPaise = 0;
    let cardTotalPaise = 0;
    let creditColReceivablesPaise = 0;
    let explicitReceiptsPaise = 0;
    for (const d of collectionsSnap.docs) {
      const c = d.data();
      if (c.status === 'reversed' || c.settlementStatus === 'reversed' || c.settlementStatus === 'rejected') continue;
      digestItems.push(`c:${d.id}:v${c.recordVersion ?? 1}`);
      const p = toPaise(Number(c.amount) || 0);
      if (c.modeCategory === 'cash') {
        cashTotalPaise += p;
        if (c.paymentPurpose === 'other_receipt' || c.paymentPurpose === 'credit_recovery') {
          explicitReceiptsPaise += p;
        }
      } else if (c.modeCategory === 'digital') {
        digitalTotalPaise += p;
        if (c.paymentChannel === 'card_pos') cardTotalPaise += p;
        else upiTotalPaise += p;
      } else if (c.modeCategory === 'credit') {
        creditColReceivablesPaise += p;
      }
    }

    let creditLedgerSalesPaise = 0;
    let creditLedgerCollectionsPaise = 0;
    for (const d of creditSnap.docs) {
      const l = d.data();
      if (l.status !== 'posted') continue;
      digestItems.push(`cl:${d.id}:v${l.recordVersion ?? 1}`);
      const p = toPaise(Number(l.amount) || 0);
      if (l.entryType === 'credit_sale') creditLedgerSalesPaise += p;
      else if (l.entryType === 'credit_collection') creditLedgerCollectionsPaise += p;
    }

    const creditSalesPaise = creditLedgerSalesPaise > 0 ? creditLedgerSalesPaise : creditColReceivablesPaise;
    const receiptsPaise = creditLedgerCollectionsPaise > 0 ? creditLedgerCollectionsPaise : explicitReceiptsPaise;

    let cashDrawerExpensesPaise = 0;
    let pettyCashExpensesPaise = 0;
    let bankDigitalExpensesPaise = 0;
    let advancesPaise = 0;
    let totalExpensesPaise = 0;
    for (const d of expensesSnap.docs) {
      const e = d.data();
      if (e.status !== 'approved' && e.status !== 'locked' && e.locked !== true) continue;
      if (e.status === 'reversed' || e.status === 'cancelled') continue;
      digestItems.push(`e:${d.id}:v${e.recordVersion ?? 1}`);
      const p = toPaise(Number(e.amount) || 0);
      const catLower = String(e.categoryName || '').trim().toLowerCase();
      const isAdv = e.isAdvance === true || catLower === 'advance' || catLower === 'advances' || catLower === 'staff advance';
      if (isAdv) {
        advancesPaise += p;
      } else {
        totalExpensesPaise += p;
        if (e.custodySource === 'petty_cash') pettyCashExpensesPaise += p;
        else if (e.custodySource === 'bank' || e.custodySource === 'digital') bankDigitalExpensesPaise += p;
        else if (e.custodySource === 'cash_drawer' || e.modeCategory === 'cash') cashDrawerExpensesPaise += p;
        else bankDigitalExpensesPaise += p;
      }
    }

    const pettyFloatPaise = toPaise(Number(cfg?.pettyCashFloatAmount ?? 5000));
    let pettyReplPaise = 0;
    let pettyRetPaise = 0;
    let pettyAdjPaise = 0;
    for (const d of pettySnap.docs) {
      const m = d.data();
      if (m.status !== 'approved') continue;
      digestItems.push(`pm:${d.id}:v${m.recordVersion ?? 1}`);
      const p = toPaise(Math.abs(Number(m.amount) || 0));
      if (m.movementType === 'replenishment') pettyReplPaise += p;
      else if (m.movementType === 'return_to_drawer') pettyRetPaise += p;
      else if (m.movementType === 'adjustment') pettyAdjPaise += toPaise(Number(m.amount) || 0);
    }
    const pettyCashClosingPaise = pettyFloatPaise + pettyReplPaise - pettyCashExpensesPaise - pettyRetPaise + pettyAdjPaise;

    let lubesSalesPaise = 0;
    let lubesCashPaise = 0;
    for (const d of lubeTxSnap.docs) {
      const t = d.data();
      if (t.entryType !== 'sale' || (t.status !== 'approved' && t.locked !== true)) continue;
      digestItems.push(`lt:${d.id}:v${t.recordVersion ?? 1}`);
      const p = toPaise(Number(t.totalAmount) || 0);
      lubesSalesPaise += p;
      if (t.paymentChannel === 'cash') lubesCashPaise += p;
    }
    for (const d of lube2TSnap.docs) {
      const r = d.data();
      if (r.status !== 'approved' && r.locked !== true) continue;
      digestItems.push(`l2t:${d.id}:v${r.recordVersion ?? 1}`);
      const p = toPaise(Number(r.salesAmount) || 0);
      lubesSalesPaise += p;
      if (r.paymentChannel === 'cash') lubesCashPaise += p;
    }

    // Authoritative Workbook E42 Expected Cash Formula (Approved Sources Only)
    const expectedCashPaise =
      fuelSalesPaise > 0
        ? fuelSalesPaise + receiptsPaise - digitalTotalPaise - advancesPaise - creditSalesPaise - cashDrawerExpensesPaise
        : cashTotalPaise - cashDrawerExpensesPaise;

    // Authoritative Physical Cash from Cash Denomination record (with independent denomination math check)
    const denomDoc = denomSnap.docs[0];
    const denomData = denomDoc?.data();
    const hasDenom = Boolean(denomDoc);
    if (denomDoc) {
      digestItems.push(`dn:${denomDoc.id}:v${denomData?.recordVersion ?? 1}:${denomData?.status}`);
    }
    if ((targetStatus === 'closed' || targetStatus === 'verified') && expectedCashPaise > 0 && !hasDenom) {
      throw new HttpsError('failed-precondition', 'Cannot close/verify business day without a recorded physical cash denomination count.');
    }
    let actualCashPaise = hasDenom ? toPaise(Number(denomData?.physicalCashTotal) || 0) : 0;
    if (hasDenom && denomData?.counts && typeof denomData.counts === 'object') {
      const c = denomData.counts as Record<string, unknown>;
      const recomputedDenomPaise =
        (Number(c.d500) || 0) * 50000 +
        (Number(c.d200) || 0) * 20000 +
        (Number(c.d100) || 0) * 10000 +
        (Number(c.d50) || 0) * 5000 +
        (Number(c.d20) || 0) * 2000 +
        (Number(c.d10) || 0) * 1000 +
        (Number(c.d5) || 0) * 500 +
        (Number(c.d2) || 0) * 200 +
        (Number(c.d1) || 0) * 100 +
        toPaise(Number(c.looseCoinsAmount) || 0);
      if (Math.abs(actualCashPaise - recomputedDenomPaise) > 1) {
        throw new HttpsError(
          'failed-precondition',
          `Cash denomination integrity mismatch: stored total ₹${fromPaise(actualCashPaise)} != recomputed ₹${fromPaise(recomputedDenomPaise)}.`
        );
      }
      actualCashPaise = recomputedDenomPaise;
    }
    const cashDifferencePaise = hasDenom ? actualCashPaise - expectedCashPaise : 0;

    digestItems.sort();
    const sourceRecordDigest = crypto.createHash('sha256').update(digestItems.join('|')).digest('hex');

    computedSummary = {
      msLitres,
      msAmount: fromPaise(msAmountPaise),
      hsdLitres,
      hsdAmount: fromPaise(hsdAmountPaise),
      totalFuelSales: fromPaise(fuelSalesPaise),
      cashCollections: fromPaise(cashTotalPaise),
      digitalCollections: fromPaise(digitalTotalPaise),
      upiCollections: fromPaise(upiTotalPaise),
      cardPosCollections: fromPaise(cardTotalPaise),
      creditSales: fromPaise(creditSalesPaise),
      creditCollections: fromPaise(creditLedgerCollectionsPaise),
      receiptsTotal: fromPaise(receiptsPaise),
      advancesTotal: fromPaise(advancesPaise),
      lubricantsCash: fromPaise(lubesCashPaise),
      lubricantsSales: fromPaise(lubesSalesPaise),
      totalCollections: fromPaise(cashTotalPaise + digitalTotalPaise + creditColReceivablesPaise),
      totalExpenses: fromPaise(totalExpensesPaise),
      cashDrawerExpenses: fromPaise(cashDrawerExpensesPaise),
      pettyCashExpenses: fromPaise(pettyCashExpensesPaise),
      bankDigitalExpenses: fromPaise(bankDigitalExpensesPaise),
      pettyCashFloat: fromPaise(pettyFloatPaise),
      pettyCashClosing: fromPaise(pettyCashClosingPaise),
      expectedCash: fromPaise(expectedCashPaise),
      actualCash: fromPaise(actualCashPaise),
      cashDifference: fromPaise(cashDifferencePaise),
      computedByServer: true,
      sourceRecordDigest,
    };

    const now = FieldValue.serverTimestamp();
    const nextVersion = serverVersion + 1;
    const existingReopenHistory = Array.isArray(cur?.reopenHistory) ? [...cur!.reopenHistory] : [];
    const existingVerifiedHistory = Array.isArray(cur?.verifiedSnapshotHistory)
      ? [...cur!.verifiedSnapshotHistory]
      : [];

    if (isHistoricalReopen) {
      existingReopenHistory.push({
        unlockReference: `reopen_${Date.now()}`,
        reason: String(reason || '').trim().slice(0, 300),
        actorUid: caller.uid,
        actorName: caller.displayName,
        actorRole: caller.role,
        timestamp: new Date().toISOString(),
        beforeValues: {
          status: currentStatus,
          expectedCash: cur?.expectedCash ?? 0,
          actualCash: cur?.actualCash ?? 0,
          cashDifference: cur?.cashDifference ?? 0,
        },
      });
    }

    const verifiedSnapshot =
      targetStatus === 'verified'
        ? {
            verifiedAt: new Date().toISOString(),
            verifiedBy: caller.uid,
            verifiedByName: caller.displayName,
            recordVersion: nextVersion,
            sourceRecordDigest,
            msLitres,
            hsdLitres,
            totalFuelSales: fromPaise(fuelSalesPaise),
            expectedCash: fromPaise(expectedCashPaise),
            actualCash: fromPaise(actualCashPaise),
            cashDifference: fromPaise(cashDifferencePaise),
          }
        : cur?.verifiedSnapshot;

    if (targetStatus === 'verified' && verifiedSnapshot) {
      existingVerifiedHistory.push(verifiedSnapshot);
    }

    const body: Record<string, unknown> = {
      stationId,
      businessDate,
      status: targetStatus,
      locked: targetStatus === 'closed' || targetStatus === 'verified',
      reopenApproved: isHistoricalReopen ? true : (targetStatus === 'open' ? Boolean(cur?.reopenApproved) : false),
      ...computedSummary,
      remarks: String(remarks || '').trim().slice(0, 400),
      recordVersion: nextVersion,
      reopenHistory: existingReopenHistory,
      verifiedSnapshotHistory: existingVerifiedHistory,
      ...(verifiedSnapshot ? { verifiedSnapshot } : {}),
      ...(targetStatus === 'submitted' ? { submittedBy: caller.uid, submittedAt: now } : {}),
      ...(targetStatus === 'closed' ? { closedBy: caller.uid, closedAt: now } : {}),
      ...(targetStatus === 'verified' ? { verifiedBy: caller.uid, verifiedAt: now } : {}),
      ...(isHistoricalReopen ? { reopenReason: String(reason || '').trim().slice(0, 300) } : {}),
      ...(emergencySelfApproval ? { emergencySelfApproval: true, emergencySelfApprovalReason: String(emergencySelfApprovalReason || '').trim().slice(0, 300) } : {}),
      updatedAt: now,
      updatedBy: caller.uid,
    };

    if (cur) {
      tx.update(closingRef, body);
    } else {
      tx.set(closingRef, {
        ...body,
        createdAt: now,
        createdBy: caller.uid,
      });
    }

    writeAuditInTx(tx, {
      stationId,
      entityType: 'dailyClosing',
      entityId: closingId,
      operation: isHistoricalReopen ? 'reopen_business_day' : `daily_closing_${targetStatus}`,
      businessDate,
      summary: `Business day ${businessDate} transitioned ${currentStatus} -> ${targetStatus} [Server-Recomputed Exp ₹${computedSummary.expectedCash}, Act ₹${computedSummary.actualCash}, Diff ₹${computedSummary.cashDifference}]`,
      caller,
      statusBefore: currentStatus,
      statusAfter: targetStatus,
      reason: emergencySelfApproval ? `[EMERGENCY SELF-APPROVAL] ${emergencySelfApprovalReason}` : (reason || remarks),
      recordVersion: nextVersion,
    });
  });

  return { ok: true, closingId, status: targetStatus, summary: computedSummary };
});

/**
 * 7. Atomic Credit Settlement (DEFECT 6 FIX: Transactional Balance Read + Customer Lock + Deterministic Idempotency)
 */
export const postCreditSettlement = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  const {
    stationId,
    businessDate,
    customerId,
    customerName,
    amount,
    paymentModeName,
    receiptNo,
    utrReference,
    idempotencyKey: clientKey,
    notes,
  } = request.data as {
    stationId: string;
    businessDate: string;
    customerId: string;
    customerName: string;
    amount: number;
    paymentModeName: string;
    receiptNo?: string;
    utrReference?: string;
    idempotencyKey?: string;
    notes?: string;
  };

  assertStationScope(caller, stationId);
  if (
    !customerId ||
    typeof customerId !== 'string' ||
    !businessDate ||
    !/^\d{4}-\d{2}-\d{2}$/.test(businessDate) ||
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    !(amount > 0)
  ) {
    throw new HttpsError('invalid-argument', 'Valid customerId, YYYY-MM-DD businessDate, and finite positive amount are required.');
  }

  const normUtr = normalizeUtr(utrReference);
  const settlePaise = toPaise(amount);
  const rawKey = (clientKey && clientKey.trim()) || `${stationId}_${customerId}_${businessDate}_${normUtr || receiptNo || settlePaise}`;
  const deterministicKey = `credit_settle_${rawKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96)}`;
  const entryId = deterministicKey;

  const entryRef = db.collection('creditLedger').doc(entryId);
  const custRef = db.collection('creditCustomers').doc(customerId);
  const cfgRef = db.collection('stationConfig').doc(stationId);
  const utrRef = normUtr ? db.collection('utrRegistry').doc(`${stationId}_${normUtr}`) : null;
  const ledgerQuery = db
    .collection('creditLedger')
    .where('stationId', '==', stationId)
    .where('customerId', '==', customerId);

  let remainingOutstanding = 0;

  await db.runTransaction(async (tx) => {
    await assertBusinessDayOpenInTx(tx, stationId, businessDate);

    // ALL reads MUST execute inside the transaction so concurrent settlements strictly serialize!
    const [cfgSnap, existingEntrySnap, custSnap, ledgerSnap, utrSnap] = await Promise.all([
      tx.get(cfgRef),
      tx.get(entryRef),
      tx.get(custRef),
      tx.get(ledgerQuery),
      utrRef ? tx.get(utrRef) : Promise.resolve(null),
    ]);

    const cfgData = cfgSnap.exists ? cfgSnap.data() : undefined;
    if (cfgData?.modules?.creditLedger !== true) {
      throw new HttpsError(
        'failed-precondition',
        'Credit Ledger module is currently disabled by Super Admin. Enable Credit Ledger in Super Admin Console → H. Modules before posting settlements.'
      );
    }

    if (!custSnap.exists) {
      throw new HttpsError('not-found', `Credit customer "${customerId}" does not exist.`);
    }
    const custData = custSnap.data()!;
    if (custData.stationId !== stationId) {
      throw new HttpsError('permission-denied', 'Cross-station credit customer access denied.');
    }
    if (custData.isActive === false) {
      throw new HttpsError('failed-precondition', 'Cannot post settlement against a deactivated credit customer.');
    }
    if (existingEntrySnap.exists) {
      throw new HttpsError('already-exists', `Duplicate settlement blocked (idempotencyKey: ${deterministicKey}).`);
    }
    if (utrSnap && utrSnap.exists) {
      throw new HttpsError('already-exists', `Duplicate UTR blocked: ${normUtr} is already used.`);
    }

    // Authoritative ledger balance computation from strictly 'posted' entries INSIDE transaction
    let salesPaise = 0;
    let collectionsPaise = 0;
    let adjustmentsPaise = 0;
    for (const d of ledgerSnap.docs) {
      const row = d.data();
      if (row.status !== 'posted') continue;
      const p = toPaise(Number(row.amount) || 0);
      if (row.entryType === 'credit_sale') salesPaise += p;
      else if (row.entryType === 'credit_collection') collectionsPaise += p;
      else if (row.entryType === 'adjustment') adjustmentsPaise += p;
    }
    const outstandingPaise = Math.max(0, salesPaise - collectionsPaise + adjustmentsPaise);
    if (settlePaise > outstandingPaise) {
      throw new HttpsError(
        'failed-precondition',
        `Over-collection blocked: settlement ₹${(settlePaise / 100).toFixed(2)} exceeds outstanding balance ₹${(outstandingPaise / 100).toFixed(2)}.`
      );
    }

    const nextOutstandingPaise = outstandingPaise - settlePaise;
    remainingOutstanding = fromPaise(nextOutstandingPaise);
    const now = FieldValue.serverTimestamp();

    tx.set(entryRef, {
      stationId,
      businessDate,
      customerId,
      customerName: String(customerName || '').trim().slice(0, 120),
      entryType: 'credit_collection',
      amount: fromPaise(settlePaise),
      paymentModeName: String(paymentModeName || 'Cash').trim().slice(0, 60),
      receiptNo: String(receiptNo || '').trim().slice(0, 60),
      utrReference: normUtr,
      normalizedUtr: normUtr,
      idempotencyKey: deterministicKey,
      status: 'posted',
      notes: String(notes || '').trim().slice(0, 300),
      recordVersion: 1,
      createdAt: now,
      createdBy: caller.uid,
      updatedAt: now,
      updatedBy: caller.uid,
    });

    // Atomically bump customer ledgerVersion so concurrent transactions targeting the same customer serialize cleanly
    if (custSnap.exists) {
      const prevVer = typeof custSnap.data()?.ledgerVersion === 'number' ? custSnap.data()!.ledgerVersion : 0;
      tx.update(custRef, {
        cachedOutstandingBalance: remainingOutstanding,
        ledgerVersion: prevVer + 1,
        lastSettlementAt: now,
        updatedAt: now,
        updatedBy: caller.uid,
      });
    }

    if (utrRef) {
      tx.set(utrRef, {
        stationId,
        normalizedUtr: normUtr,
        entityType: 'creditLedger',
        entityId: entryId,
        amount: fromPaise(settlePaise),
        businessDate,
        settledBy: caller.uid,
        settledByRole: caller.role,
        createdAt: now,
      });
    }

    writeAuditInTx(tx, {
      stationId,
      entityType: 'creditLedger',
      entityId: entryId,
      operation: 'post_credit_settlement',
      businessDate,
      summary: `Credit settlement ₹${fromPaise(settlePaise).toFixed(2)} for ${customerName}${normUtr ? ` (UTR ${normUtr})` : ''} (Remaining: ₹${remainingOutstanding.toFixed(2)})`,
      caller,
      idempotencyKey: deterministicKey,
    });
  });

  return { ok: true, entryId, idempotencyKey: deterministicKey, remainingOutstanding };
});
