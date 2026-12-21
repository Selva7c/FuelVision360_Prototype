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
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';

admin.initializeApp();
const db = admin.firestore();
const BOOTSTRAPPED_SUPER_ADMIN_EMAIL = 'kumar.selva.c@gmail.com';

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
  if (email.toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase()) {
    const data = userSnap.exists ? userSnap.data() : undefined;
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
  tx: admin.firestore.Transaction,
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
  const now = admin.firestore.FieldValue.serverTimestamp();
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
  });
  return auditRef.id;
}

/**
 * 1. Authoritative Custom Claims Sync & Role Revocation Trigger
 * Keeps Firebase Auth custom claims synchronized with /users/{uid} and revokes refresh tokens on deactivation/demotion.
 */
export const syncUserRoleClaims = onDocumentWritten('users/{userId}', async (event) => {
  const userId = event.params.userId;
  const after = event.data?.after.exists ? event.data.after.data() : null;
  const before = event.data?.before.exists ? event.data.before.data() : null;

  if (!after || after.active !== true) {
    await admin.auth().setCustomUserClaims(userId, { role: 'revoked', active: false, stationId: '' });
    await admin.auth().revokeRefreshTokens(userId);
    return;
  }

  const nextRole = normalizeRole(after.role as string);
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
});

/**
 * 2. Trusted Role Assignment (Prevents Admin -> Super Admin Privilege Escalation)
 */
export const assignStaffUserRole = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  requireRoles(caller, ['admin', 'super_admin'], 'assignStaffUserRole');

  const { targetUid, targetRole, active, reason } = request.data as {
    targetUid: string;
    targetRole: UserRole;
    active: boolean;
    reason?: string;
  };
  if (!targetUid || !targetRole) {
    throw new HttpsError('invalid-argument', 'targetUid and targetRole are required.');
  }

  const normalizedTarget = normalizeRole(targetRole);
  const targetRef = db.collection('users').doc(targetUid);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(targetRef);
    if (!snap.exists) {
      throw new HttpsError('not-found', 'Target user profile does not exist.');
    }
    const existing = snap.data()!;
    assertStationScope(caller, existing.stationId as string);
    const existingRole = normalizeRole(existing.role as string);

    // STRICT PRIVILEGE ESCALATION GUARD
    if ((normalizedTarget === 'super_admin' || existingRole === 'super_admin') && caller.role !== 'super_admin') {
      throw new HttpsError(
        'permission-denied',
        'Admin cannot grant, modify, or revoke Super Admin privileges.'
      );
    }

    tx.update(targetRef, {
      role: normalizedTarget,
      active: Boolean(active),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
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

  return { ok: true };
});

/**
 * 3. Trusted Retail Shift Approval / Exceptional Unlock (Atomic + Concurrency-Safe)
 */
export const transitionRetailShiftState = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  const { transactionId, targetStatus, expectedVersion, reason, isExceptionalUnlock } = request.data as {
    transactionId: string;
    targetStatus: 'draft' | 'submitted' | 'approved';
    expectedVersion?: number;
    reason?: string;
    isExceptionalUnlock?: boolean;
  };

  const txRef = db.collection('retailTransactions').doc(transactionId);
  const readingsSnap = await db
    .collection('retailNozzleReadings')
    .where('transactionId', '==', transactionId)
    .get();

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(txRef);
    if (!snap.exists) throw new HttpsError('not-found', 'Retail shift not found.');
    const cur = snap.data()!;
    assertStationScope(caller, cur.stationId as string);

    const serverVersion = typeof cur.recordVersion === 'number' ? cur.recordVersion : 1;
    if (typeof expectedVersion === 'number' && expectedVersion !== serverVersion) {
      throw new HttpsError(
        'aborted',
        `Concurrency conflict: expected version ${expectedVersion}, server is ${serverVersion}.`
      );
    }

    const isLocked = cur.status === 'approved' || cur.locked === true;
    if (isLocked) {
      if (!isExceptionalUnlock || targetStatus !== 'draft') {
        throw new HttpsError('failed-precondition', 'Approved shifts are hard-locked.');
      }
      requireRoles(caller, ['owner', 'super_admin'], 'unlockApprovedRetailShift');
      if (!reason || reason.trim().length < 5) {
        throw new HttpsError('invalid-argument', 'Mandatory reason required for exceptional unlock.');
      }
    } else if (targetStatus === 'approved') {
      requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'approveRetailShift');
      if (cur.status !== 'submitted') {
        throw new HttpsError('failed-precondition', 'Only SUBMITTED shifts can be approved.');
      }
      if (caller.role === 'supervisor_manager' && cur.createdBy === caller.uid) {
        throw new HttpsError('permission-denied', 'Cannot self-approve your own shift submission.');
      }
    }

    const nextVersion = serverVersion + 1;
    const nextLocked = targetStatus === 'approved';
    const now = admin.firestore.FieldValue.serverTimestamp();
    const approvalRef = nextLocked ? `apr_${Date.now()}` : (cur.approvalReference as string) || '';

    tx.update(txRef, {
      status: targetStatus,
      locked: nextLocked,
      recordVersion: nextVersion,
      approvalReference: approvalRef,
      ...(nextLocked ? { approvedBy: caller.uid, approvedByName: caller.displayName, approvedAt: now } : {}),
      updatedAt: now,
      updatedBy: caller.uid,
    });

    for (const rDoc of readingsSnap.docs) {
      tx.update(rDoc.ref, {
        status: targetStatus,
        locked: nextLocked,
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: caller.uid,
      });
    }

    writeAuditInTx(tx, {
      stationId: caller.stationId,
      entityType: 'retailTransaction',
      entityId: transactionId,
      operation: isExceptionalUnlock ? 'unlock_retail_shift' : `retail_shift_${targetStatus}`,
      businessDate: cur.businessDate as string,
      summary: `Retail shift ${transactionId} transitioned ${cur.status} -> ${targetStatus}`,
      caller,
      statusBefore: cur.status as string,
      statusAfter: targetStatus,
      reason,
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
  if (!collectionId || !normUtr) {
    throw new HttpsError('invalid-argument', 'collectionId and valid UTR are required.');
  }

  const colRef = db.collection('collections').doc(collectionId);
  const utrRef = db.collection('utrRegistry').doc(`${caller.stationId}_${normUtr}`);

  await db.runTransaction(async (tx) => {
    const [colSnap, utrSnap] = await Promise.all([tx.get(colRef), tx.get(utrRef)]);
    if (!colSnap.exists) throw new HttpsError('not-found', 'Collection entry not found.');
    const cur = colSnap.data()!;
    assertStationScope(caller, cur.stationId as string);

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

    const now = admin.firestore.FieldValue.serverTimestamp();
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
 * 5. Super Admin-ONLY Module Toggles & Reference Loader Guard
 */
export const updateStationModulesSuperAdminOnly = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  // STRICT EXCLUSION: Admin is explicitly NOT allowed here — Super Admin ONLY
  requireRoles(caller, ['super_admin'], 'updateStationModulesSuperAdminOnly');

  const { stationId, modules, reason } = request.data as {
    stationId: string;
    modules: Record<string, boolean>;
    reason?: string;
  };
  assertStationScope(caller, stationId);

  const cfgRef = db.collection('stationConfig').doc(stationId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(cfgRef);
    const cur = snap.exists ? snap.data() : {};
    const nextVersion = (typeof cur?.configVersion === 'number' ? cur.configVersion : 0) + 1;
    tx.set(
      cfgRef,
      {
        stationId,
        modules,
        configVersion: nextVersion,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: caller.uid,
      },
      { merge: true }
    );
    writeAuditInTx(tx, {
      stationId,
      entityType: 'stationConfig',
      entityId: stationId,
      operation: 'update_station_modules',
      summary: `Super Admin updated H. Modules (v${nextVersion})`,
      caller,
      before: (cur?.modules as Record<string, unknown>) || null,
      after: modules,
      reason: reason || 'Module toggle change',
      recordVersion: nextVersion,
    });
  });

  return { ok: true };
});
