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
    auditSource: 'server_function',
  });
  return auditRef.id;
}

async function assertBusinessDayOpenInTx(
  tx: admin.firestore.Transaction,
  stationId: string,
  businessDate: string
): Promise<void> {
  const closingRef = db.collection('dailyClosings').doc(`${stationId}_${businessDate}`);
  const closingSnap = await tx.get(closingRef);
  if (closingSnap.exists) {
    const status = closingSnap.data()?.status;
    if (status === 'closed' || status === 'verified') {
      throw new HttpsError(
        'failed-precondition',
        `Business day ${businessDate} is ${String(status).toUpperCase()} and read-only. Authorized reopening is required first.`
      );
    }
  }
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
  if (!targetUid || !targetRole) {
    throw new HttpsError('invalid-argument', 'targetUid and targetRole are required.');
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

    shouldRevoke = !active || existingRole !== normalizedTarget;

    tx.update(targetRef, {
      ...(displayName ? { displayName: String(displayName).trim().slice(0, 100) } : {}),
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
 * 3. Trusted Retail Shift Approval / Exceptional Unlock (Atomic + Concurrency-Safe + Separation of Duties)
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
    await assertBusinessDayOpenInTx(tx, cur.stationId as string, cur.businessDate as string);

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
      requireRoles(caller, ['owner', 'admin', 'super_admin'], 'unlockApprovedRetailShift');
      if (!reason || reason.trim().length < 5) {
        throw new HttpsError('invalid-argument', 'Mandatory reason required for exceptional unlock.');
      }
    } else if (targetStatus === 'approved') {
      requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'approveRetailShift');
      if (cur.status !== 'submitted') {
        throw new HttpsError('failed-precondition', 'Only SUBMITTED shifts can be approved.');
      }
      // Consistent Separation of Duties across Supervisor, Owner, and Admin
      if (caller.role !== 'super_admin' && cur.createdBy === caller.uid) {
        throw new HttpsError(
          'permission-denied',
          'Separation of duties: cannot self-approve a shift you created or submitted.'
        );
      }
    }

    const nextVersion = serverVersion + 1;
    const nextLocked = targetStatus === 'approved';
    const now = admin.firestore.FieldValue.serverTimestamp();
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
      recordVersion: nextVersion,
      approvalReference: approvalRef,
      unlockHistory: nextUnlockHistory,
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
    await assertBusinessDayOpenInTx(tx, cur.stationId as string, cur.businessDate as string);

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
 * 5. Super Admin-ONLY Module Toggles (H. Modules Guard)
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

/**
 * 6. Trusted Daily Closing State Machine (OPEN -> SUBMITTED -> CLOSED -> VERIFIED)
 * Enforces strict transitions (no skipping), separation of duties, and verifiedSnapshot preservation on reopen.
 */
export const transitionDailyClosingState = onCall(async (request) => {
  const caller = await resolveVerifiedCaller(request);
  const {
    stationId,
    businessDate,
    targetStatus,
    summaryPayload,
    remarks,
    reason,
    expectedVersion,
  } = request.data as {
    stationId: string;
    businessDate: string;
    targetStatus: 'open' | 'submitted' | 'closed' | 'verified';
    summaryPayload: {
      msLitres: number;
      msAmount: number;
      hsdLitres: number;
      hsdAmount: number;
      totalFuelSales: number;
      lubesSalesTotal: number;
      cashTotal: number;
      digitalTotal: number;
      creditTotal: number;
      receiptsTotal?: number;
      advancesTotal?: number;
      expenseTotal: number;
      pettyCashClosing?: number;
      expectedCash: number;
      actualCash: number;
      cashDifference: number;
    };
    remarks?: string;
    reason?: string;
    expectedVersion?: number;
  };

  assertStationScope(caller, stationId);
  if (!businessDate || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    throw new HttpsError('invalid-argument', 'Valid YYYY-MM-DD businessDate is required.');
  }

  const closingId = `${stationId}_${businessDate}`;
  const closingRef = db.collection('dailyClosings').doc(closingId);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(closingRef);
    const cur = snap.exists ? snap.data()! : null;
    const currentStatus = (cur?.status as string) || 'open';

    const serverVersion = typeof cur?.recordVersion === 'number' ? cur.recordVersion : 0;
    if (cur && typeof expectedVersion === 'number' && expectedVersion !== serverVersion) {
      throw new HttpsError(
        'aborted',
        `Concurrency conflict: expected version ${expectedVersion}, server is ${serverVersion}.`
      );
    }

    // Strict state machine — NO skipping
    if (targetStatus === 'submitted') {
      if (currentStatus !== 'open') {
        throw new HttpsError('failed-precondition', `Cannot submit day from status "${currentStatus}".`);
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
      if (caller.role !== 'super_admin' && submitter === caller.uid) {
        throw new HttpsError('permission-denied', 'Separation of duties: submitter cannot self-close the business day.');
      }
    } else if (targetStatus === 'verified') {
      requireRoles(caller, ['owner', 'admin', 'super_admin'], 'verifyBusinessDay');
      if (currentStatus !== 'closed') {
        throw new HttpsError(
          'failed-precondition',
          `Strict closing lifecycle: business day must be CLOSED before VERIFIED (current: "${currentStatus}").`
        );
      }
      const closer = (cur?.closedBy as string) || '';
      if (caller.role !== 'super_admin' && closer === caller.uid) {
        throw new HttpsError('permission-denied', 'Separation of duties: closer cannot self-verify the business day.');
      }
    } else if (targetStatus === 'open') {
      if (currentStatus === 'submitted') {
        requireRoles(caller, ['supervisor_manager', 'owner', 'admin', 'super_admin'], 'returnSubmittedDay');
      } else if (currentStatus === 'closed' || currentStatus === 'verified') {
        requireRoles(caller, ['owner', 'admin', 'super_admin'], 'reopenBusinessDay');
        if (!reason || reason.trim().length < 5) {
          throw new HttpsError('invalid-argument', 'Mandatory reason (>= 5 characters) required to reopen a closed/verified day.');
        }
      }
    }

    const now = admin.firestore.FieldValue.serverTimestamp();
    const nextVersion = serverVersion + 1;
    const isReopen = (currentStatus === 'closed' || currentStatus === 'verified') && targetStatus === 'open';
    const existingReopenHistory = Array.isArray(cur?.reopenHistory) ? [...cur!.reopenHistory] : [];
    const existingVerifiedHistory = Array.isArray(cur?.verifiedSnapshotHistory)
      ? [...cur!.verifiedSnapshotHistory]
      : [];

    if (isReopen) {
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
            snapshotId: `vsnap_${Date.now()}`,
            verifiedAt: new Date().toISOString(),
            verifiedByUid: caller.uid,
            verifiedByName: caller.displayName,
            verifiedByRole: caller.role,
            recordVersion: nextVersion,
            ...summaryPayload,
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
      ...summaryPayload,
      remarks: String(remarks || '').trim().slice(0, 400),
      recordVersion: nextVersion,
      reopenHistory: existingReopenHistory,
      verifiedSnapshotHistory: existingVerifiedHistory,
      ...(verifiedSnapshot ? { verifiedSnapshot } : {}),
      ...(targetStatus === 'submitted' ? { submittedBy: caller.uid, submittedAt: now } : {}),
      ...(targetStatus === 'closed' ? { closedBy: caller.uid, closedAt: now } : {}),
      ...(targetStatus === 'verified' ? { verifiedBy: caller.uid, verifiedAt: now } : {}),
      ...(isReopen ? { reopenReason: String(reason || '').trim().slice(0, 300) } : {}),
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
      operation: isReopen ? 'reopen_business_day' : `daily_closing_${targetStatus}`,
      businessDate,
      summary: `Business day ${businessDate} transitioned ${currentStatus} -> ${targetStatus} (Exp ₹${summaryPayload.expectedCash}, Act ₹${summaryPayload.actualCash}, Diff ₹${summaryPayload.cashDifference})`,
      caller,
      statusBefore: currentStatus,
      statusAfter: targetStatus,
      reason: reason || remarks,
      recordVersion: nextVersion,
    });
  });

  return { ok: true, closingId, status: targetStatus };
});

/**
 * 7. Atomic Credit Settlement (Server-Side Balance Check + Deterministic UTR Lock)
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
    notes?: string;
  };

  assertStationScope(caller, stationId);
  if (!customerId || !businessDate || !(amount > 0)) {
    throw new HttpsError('invalid-argument', 'Valid customerId, businessDate, and positive amount are required.');
  }

  const normUtr = normalizeUtr(utrReference);
  const ledgerSnap = await db
    .collection('creditLedger')
    .where('stationId', '==', stationId)
    .where('customerId', '==', customerId)
    .get();

  const entryRef = db.collection('creditLedger').doc();
  const utrRef = normUtr ? db.collection('utrRegistry').doc(`${stationId}_${normUtr}`) : null;

  await db.runTransaction(async (tx) => {
    await assertBusinessDayOpenInTx(tx, stationId, businessDate);
    if (utrRef) {
      const utrSnap = await tx.get(utrRef);
      if (utrSnap.exists) {
        throw new HttpsError('already-exists', `Duplicate UTR blocked: ${normUtr} is already used.`);
      }
    }

    // Authoritative ledger balance computation
    let salesPaise = 0;
    let collectionsPaise = 0;
    let adjustmentsPaise = 0;
    for (const d of ledgerSnap.docs) {
      const row = d.data();
      if (row.status === 'reversed') continue;
      const p = Math.round((Number(row.amount) || 0) * 100);
      if (row.entryType === 'credit_sale') salesPaise += p;
      else if (row.entryType === 'credit_collection') collectionsPaise += p;
      else if (row.entryType === 'adjustment') adjustmentsPaise += p;
    }
    const outstandingPaise = Math.max(0, salesPaise - collectionsPaise + adjustmentsPaise);
    const settlePaise = Math.round(amount * 100);
    if (settlePaise > outstandingPaise) {
      throw new HttpsError(
        'failed-precondition',
        `Over-collection blocked: settlement ₹${(settlePaise / 100).toFixed(2)} exceeds outstanding balance ₹${(outstandingPaise / 100).toFixed(2)}.`
      );
    }

    const now = admin.firestore.FieldValue.serverTimestamp();
    const idempotencyKey = `credit_settle_${stationId}_${customerId}_${businessDate}_${normUtr || receiptNo || entryRef.id}`;

    tx.set(entryRef, {
      stationId,
      businessDate,
      customerId,
      customerName: String(customerName || '').trim().slice(0, 120),
      entryType: 'credit_collection',
      amount: settlePaise / 100,
      paymentModeName: String(paymentModeName || 'Cash').trim().slice(0, 60),
      receiptNo: String(receiptNo || '').trim().slice(0, 60),
      utrReference: normUtr,
      normalizedUtr: normUtr,
      idempotencyKey,
      status: 'posted',
      notes: String(notes || '').trim().slice(0, 300),
      recordVersion: 1,
      createdAt: now,
      createdBy: caller.uid,
      updatedAt: now,
      updatedBy: caller.uid,
    });

    if (utrRef) {
      tx.set(utrRef, {
        stationId,
        normalizedUtr: normUtr,
        entityType: 'creditLedger',
        entityId: entryRef.id,
        amount: settlePaise / 100,
        businessDate,
        settledBy: caller.uid,
        settledByRole: caller.role,
        createdAt: now,
      });
    }

    writeAuditInTx(tx, {
      stationId,
      entityType: 'creditLedger',
      entityId: entryRef.id,
      operation: 'post_credit_settlement',
      businessDate,
      summary: `Credit settlement ₹${(settlePaise / 100).toFixed(2)} for ${customerName}${normUtr ? ` (UTR ${normUtr})` : ''}`,
      caller,
      idempotencyKey,
    });
  });

  return { ok: true, entryId: entryRef.id };
});
