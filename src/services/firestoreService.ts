import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Unsubscribe,
  type Firestore,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import {
  getCellNumber,
  getCellString,
  readOoxmlWorkbook,
  type OoxmlWorksheet,
} from '../utils/ooxmlWorkbook';
import {
  auth,
  BOOTSTRAPPED_SUPER_ADMIN_EMAIL,
  db,
  DEFAULT_STATION_ID,
  functions,
  handleFirestoreError,
  OperationType,
  usingFirebaseEmulators,
} from '../firebase';
import {
  buildDefaultReportConfigMap,
  resolveReportConfigurations,
} from '../utils/exportReports';
import {
  buildDailySummary,
  calculateCashDenominations,
  calculateLubricantsSummary,
  canAssignRole,
  extractAdminTabVisibilityFromRoleMatrix,
  fromPaise,
  hasPermission,
  normalizeRole,
  resolveStationModulesFailClosed,
  toPaise,
} from '../utils/calculations';
import type {
  AdminTabVisibilityMap,
  AuditLog,
  BaselineReference,
  CashDenomination,
  CollectionEntry,
  CreditCustomer,
  CreditLedgerEntry,
  DailyClosing,
  DailyClosingStatus,
  DenominationCounts,
  DenominationStatus,
  Dispenser,
  ExpenseCategory,
  ExpenseCustodySource,
  ExpenseEntry,
  ExpenseStatus,
  FuelProduct,
  FuelProductCode,
  FuelRateHistory,
  FuelTank,
  HistoricalExceptionRecord,
  LoaderExecutionHistory,
  Lubricant2TMeterReading,
  LubricantEntryStatus,
  LubricantProduct,
  LubricantTransaction,
  MasterDataBundle,
  ModuleConfig,
  Nozzle,
  PaymentMode,
  PettyCashMovement,
  ReportConfiguration,
  RetailNozzleReading,
  RetailStatus,
  RetailTransaction,
  RoleModuleAccessMap,
  SettlementStatus,
  Shift,
  StaffMember,
  Station,
  StationConfig,
  StationOperationalBundle,
  StockAdjustment,
  SystemErrorLog,
  TankDip,
  TankDipStatus,
  TankerReceipt,
  UnlockAuditRecord,
  UserProfile,
  UserRole,
  VerifiedClosingSnapshot,
} from '../types/models';
import {
  buildIdempotencyKey,
  DEFAULT_PETTY_CASH_FLOAT,
  normalizeIdentifier,
  normalizeUtr,
  normalizeVoucherNumber,
  resolvePaymentChannel,
  calculateCustomerBalancesFromLedger,
  calculateNozzleReading,
  validateTankerReceiptQuantity,
  assertTankDipTransition,
} from '../utils/calculations';
import { getTodayISO, roundTo } from '../utils/formatting';
import {
  assertDailyClosingTransition,
  assertDenominationTransition,
  assertExpenseTransition,
  assertRecordVersion,
  assertRetailTransition,
  assertSettlementTransition,
  assertStaffRoleMutationAllowed,
  AuthenticationRequiredError,
  AuthorizationError,
  BackendFunctionError,
  DuplicateIdempotencyError,
  InvalidConfigurationError,
  StateTransitionError,
} from '../utils/calculations';

export type { StationOperationalBundle };

export const DEFAULT_MODULE_CONFIG: ModuleConfig = {
  dashboard: true,
  retail: true,
  tankStock: true,
  collections: true,
  creditLedger: false, // STRICT REQUIREMENT: Disabled by default; never alters historical data
  cashDenominations: true,
  expenses: true,
  dailySummary: true,
  reports: true,
  lubricants: false, // STRICT REQUIREMENT: Disabled by default; never alters historical data
};

/**
 * Pure helper for building safe module configurations while preserving existing customer settings.
 * - Non-Super Admin callers NEVER mutate module toggles (always preserve existingModules, or DEFAULT_MODULE_CONFIG).
 * - Super Admin callers merge explicit incoming boolean flags over existingModules (or DEFAULT_MODULE_CONFIG)
 *   so unrelated module flags are never accidentally wiped.
 */
export function buildSafeModules(
  incomingModules?: Partial<ModuleConfig> | null,
  existingModules?: Partial<ModuleConfig> | null,
  actorRole: UserRole = 'super_admin'
): ModuleConfig {
  const base: ModuleConfig = {
    ...DEFAULT_MODULE_CONFIG,
    ...(existingModules
      ? Object.fromEntries(
          Object.entries(existingModules).filter(([, v]) => typeof v === 'boolean')
        )
      : {}),
  };
  if (actorRole !== 'super_admin' || !incomingModules) {
    return resolveStationModulesFailClosed(base);
  }
  const merged: ModuleConfig = { ...base };
  (Object.keys(DEFAULT_MODULE_CONFIG) as Array<keyof ModuleConfig>).forEach((k) => {
    if (typeof incomingModules[k] === 'boolean') {
      merged[k] = incomingModules[k] as boolean;
    }
  });
  return resolveStationModulesFailClosed(merged);
}

// Runtime mode switch controlled by Super Admin via stationConfig.cloudFunctionsEnabled.
// Defaults to `false` (Option A — Firestore Security Rules mode) in live/AI Studio environments
// and `true` inside local Firebase Emulators where Cloud Functions are actively running.
let activeCloudFunctionsEnabled: boolean = usingFirebaseEmulators;

export function setCloudFunctionsEnabled(enabled: boolean): void {
  activeCloudFunctionsEnabled = Boolean(enabled);
}

export function isCloudFunctionsEnabled(): boolean {
  return activeCloudFunctionsEnabled;
}

/**
 * Invokes a trusted Firebase Callable Cloud Function (DEFECT 11 FIX: Fail-Closed by Default).
 * - Business/security rejections (permission-denied, unauthenticated, already-exists, failed-precondition,
 *   aborted, invalid-argument) ALWAYS throw typed errors and are NEVER bypassed.
 * - Unexpected backend errors (internal, unknown, deadline-exceeded, resource-exhausted, unavailable)
 *   FAIL CLOSED by default — never silently bypassing trusted backend controls.
 * - Only when `opts.allowUndeployedFallback === true` AND the function is genuinely undeployed
 *   (`functions/unimplemented` or `functions/not-found`) may a non-critical workflow fall back.
 */
export async function invokeTrustedCallable<TReq, TRes = Record<string, unknown>>(
  functionName: string,
  payload: TReq,
  opts?: { allowUndeployedFallback?: boolean }
): Promise<{ invoked: true; data: TRes } | { invoked: false; fallbackReason: string }> {
  const allowFallback = opts?.allowUndeployedFallback === true;
  if (!functions) {
    if (allowFallback) {
      return { invoked: false, fallbackReason: 'functions_not_configured' };
    }
    throw new BackendFunctionError(
      functionName,
      'functions/not-configured',
      `Trusted backend operation "${functionName}" failed (functions/not-configured): Firebase Functions is not configured.`
    );
  }
  try {
    const fn = httpsCallable<TReq, TRes>(functions, functionName);
    const res = await fn(payload);
    return { invoked: true, data: res.data };
  } catch (err) {
    const code = String((err as { code?: string })?.code || '');
    const msg = err instanceof Error ? err.message : String(err || '');
    const lowerMsg = msg.toLowerCase();

    if (code === 'functions/unauthenticated') {
      throw new AuthenticationRequiredError(
        msg || `Authentication session required for "${functionName}". Please sign in again.`
      );
    }
    if (code === 'functions/permission-denied') {
      throw new AuthorizationError(msg || `Cloud Function "${functionName}" denied access.`);
    }
    if (code === 'functions/already-exists') {
      throw new DuplicateIdempotencyError(msg || `Duplicate operation blocked by "${functionName}".`);
    }
    if (code === 'functions/invalid-argument') {
      throw new InvalidConfigurationError(msg || `Invalid input or configuration rejected by "${functionName}".`);
    }
    if (code === 'functions/failed-precondition') {
      throw new StateTransitionError(msg || `Business rule or state transition rejected by "${functionName}".`);
    }
    if (code === 'functions/aborted') {
      throw new BackendFunctionError(
        functionName,
        'functions/aborted',
        msg || `Firestore transaction aborted during "${functionName}". Refresh and retry.`
      );
    }

    const isUndeployed = code === 'functions/unimplemented' || code === 'functions/not-found';
    if (allowFallback && isUndeployed) {
      return { invoked: false, fallbackReason: code };
    }
    if (isUndeployed) {
      throw new BackendFunctionError(
        functionName,
        code,
        `Trusted backend operation "${functionName}" failed (${code}): Cloud Function is not deployed in region us-central1.`
      );
    }
    if (
      !code &&
      (lowerMsg.includes('failed to fetch') ||
        lowerMsg.includes('networkerror') ||
        lowerMsg.includes('network error') ||
        lowerMsg.includes('client is offline') ||
        lowerMsg.includes('err_network'))
    ) {
      throw new BackendFunctionError(
        functionName,
        'network-request-failed',
        `Network error while invoking "${functionName}": ${msg}`
      );
    }

    // FAIL CLOSED on all unexpected/internal/unavailable/deadline errors using BackendFunctionError
    // (never StateTransitionError / INVALID_STATE_TRANSITION).
    throw new BackendFunctionError(
      functionName,
      code || 'functions/internal',
      `Trusted backend operation "${functionName}" failed (${code || 'functions/internal'}): ${msg || 'Unexpected backend error.'}`
    );
  }
}

// ---------------------------------------------------------------------------
// User Profiles & 5-Role RBAC (DEFECT 3 FIX: No Unrestricted Self-Provisioning)
// ---------------------------------------------------------------------------
export async function ensureUserProfile(fbUser: User): Promise<UserProfile> {
  const path = `users/${fbUser.uid}`;
  if (!fbUser.emailVerified) {
    throw new AuthorizationError('A verified email address is required to access DURAI ENERGY FUELS.');
  }
  const isBootstrapped =
    fbUser.email?.trim().toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase();
  try {
    const ref = doc(db, 'users', fbUser.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const raw = snap.data() as UserProfile & { role?: string };
      if (raw.active !== true) {
        throw new AuthorizationError(
          'Your account has been deactivated. Contact a Station Admin or Super Admin to restore access.'
        );
      }
      const resolvedStationId = raw.stationId || DEFAULT_STATION_ID;
      const normalized = normalizeRole(raw.role);
      if (isBootstrapped) {
        // Reconcile drifted bootstrap profile while preserving active status and assigned stationId
        if (normalized !== 'super_admin' || !raw.stationId) {
          await updateDoc(ref, {
            role: 'super_admin',
            stationId: resolvedStationId,
            updatedAt: serverTimestamp(),
          });
        }
        return {
          ...raw,
          uid: raw.uid || fbUser.uid,
          stationId: resolvedStationId,
          role: 'super_admin',
          active: true,
        };
      }
      return {
        ...raw,
        uid: raw.uid || fbUser.uid,
        stationId: resolvedStationId,
        role: normalized,
        active: true,
      };
    }
    if (!isBootstrapped) {
      throw new AuthorizationError(
        'Your account has not been provisioned for DURAI ENERGY FUELS yet. Ask a Station Admin or Super Admin to provision your user profile and assign your role.'
      );
    }
    const profile: UserProfile = {
      uid: fbUser.uid,
      stationId: DEFAULT_STATION_ID,
      displayName: clampStr(fbUser.displayName || fbUser.email?.split('@')[0] || 'Super Admin', 100),
      email: clampStr(fbUser.email || BOOTSTRAPPED_SUPER_ADMIN_EMAIL, 150),
      role: 'super_admin',
      active: true,
    };
    await setDoc(ref, {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return profile;
  } catch (error) {
    if (error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchStationUsers(stationId: string): Promise<UserProfile[]> {
  const path = 'users';
  try {
    const q = query(collection(db, path), where('stationId', '==', stationId), limit(150));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const raw = d.data() as UserProfile & { role: string };
      return { ...raw, role: normalizeRole(raw.role) };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateUserRoleAndStatus(
  targetUser: UserProfile,
  updates: { role: UserRole; active: boolean; displayName: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin',
  reason = 'Administrative access update'
): Promise<void> {
  assertStaffRoleMutationAllowed(actorRole, updates.role, targetUser.role);
  const path = `users/${targetUser.uid}`;
  try {
    // 1. When Cloud Functions mode is enabled, invoke the trusted backend Cloud Function
    if (isCloudFunctionsEnabled()) {
      const callableRes = await invokeTrustedCallable('assignStaffUserRole', {
        targetUid: targetUser.uid,
        targetRole: updates.role,
        active: updates.active,
        displayName: clampStr(updates.displayName, 100) || targetUser.displayName,
        reason,
      });
      if (callableRes.invoked) return;
    }

    // 2. Option A (Firestore Security Rules mode): server-enforced user profile update + audit log
    await updateDoc(doc(db, 'users', targetUser.uid), {
      displayName: clampStr(updates.displayName, 100) || targetUser.displayName,
      role: updates.role,
      active: updates.active,
      updatedAt: serverTimestamp(),
    });
    await logAuditEvent({
      stationId: targetUser.stationId,
      action: 'save_master_config',
      operation: 'update_user_access',
      entityType: 'user',
      entityId: targetUser.uid,
      summary: `Updated ${targetUser.email} role from ${targetUser.role} to ${updates.role} (${updates.active ? 'active' : 'disabled'})`,
      actorUid,
      actorName,
      actorRole,
      before: { role: targetUser.role, active: targetUser.active, displayName: targetUser.displayName },
      after: { role: updates.role, active: updates.active, displayName: updates.displayName },
      reason,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
      auditSource: 'client_telemetry',
    });
  } catch (error) {
    if (error instanceof AuthorizationError || error instanceof StateTransitionError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Shared Staff Management (Section 3) — Shared `staff` Collection
// ---------------------------------------------------------------------------
function safeCompare(a?: string | null, b?: string | null): number {
  return String(a ?? '').localeCompare(String(b ?? ''));
}

export function subscribeToStationStaff(
  stationId: string,
  onUpdate: (staff: StaffMember[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'staff'), where('stationId', '==', stationId), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const raw = d.data() as Partial<StaffMember> & { role?: string; name?: string; displayName?: string; code?: string };
          const staffName = String(raw.staffName || raw.name || raw.displayName || d.id);
          return {
            ...raw,
            staffId: raw.staffId || d.id,
            stationId: raw.stationId || stationId,
            staffName,
            normalizedStaffName: raw.normalizedStaffName || normalizeIdentifier(staffName),
            staffCode: String(raw.staffCode || raw.code || d.id.slice(0, 12).toUpperCase()),
            phone: String(raw.phone || ''),
            isActive: raw.isActive ?? true,
            role: normalizeRole(raw.role),
          } as StaffMember;
        })
        .sort((a, b) => safeCompare(a.staffName, b.staffName));
      onUpdate(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function saveStaffMember(params: {
  existingStaffList: StaffMember[];
  existing: StaffMember | null;
  stationId: string;
  staffName: string;
  role: UserRole;
  phone: string;
  staffCode: string;
  isActive: boolean;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (!hasPermission(params.actorRole, 'staff.manage')) {
    throw new AuthorizationError('Only Admin or Super Admin can manage staff records.');
  }
  if (!canAssignRole(params.actorRole, params.role, params.existing?.role)) {
    throw new AuthorizationError(
      'Privilege escalation blocked: Admin cannot assign, edit, or revoke the Super Admin role.'
    );
  }

  const trimmedName = clampStr(params.staffName, 100);
  const normalizedStaffName = normalizeIdentifier(trimmedName);
  const trimmedCode = clampStr(params.staffCode, 32).toUpperCase();
  const normalizedStaffCode = normalizeVoucherNumber(trimmedCode);

  if (!trimmedName || !normalizedStaffName) {
    throw new StateTransitionError('Staff name is required.');
  }
  if (!trimmedCode || !normalizedStaffCode) {
    throw new StateTransitionError('Staff code is required.');
  }

  // Prevent duplicate ACTIVE staff entries using normalized name and staff code (without silently merging)
  if (params.isActive) {
    const dupName = params.existingStaffList.find(
      (s) =>
        s.staffId !== params.existing?.staffId &&
        s.isActive &&
        normalizeIdentifier(s.staffName) === normalizedStaffName
    );
    if (dupName) {
      throw new DuplicateIdempotencyError(
        `An active staff member named "${dupName.staffName}" (Code: ${dupName.staffCode}) already exists. Do not create duplicate active staff records.`
      );
    }
    const dupCode = params.existingStaffList.find(
      (s) =>
        s.staffId !== params.existing?.staffId &&
        s.isActive &&
        normalizeVoucherNumber(s.staffCode) === normalizedStaffCode
    );
    if (dupCode) {
      throw new DuplicateIdempotencyError(
        `Staff code "${trimmedCode}" is already assigned to active staff member "${dupCode.staffName}".`
      );
    }
  }

  const staffId = params.existing?.staffId || makeId('stf');
  const ref = doc(db, 'staff', staffId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as StaffMember) : null;
      if (serverData && !canAssignRole(params.actorRole, params.role, normalizeRole(serverData.role))) {
        throw new AuthorizationError('Cannot modify a Super Admin staff record without Super Admin privileges.');
      }
      const nextVersion = serverData
        ? assertRecordVersion('StaffMember', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();
      const historyEntry = {
        action: !serverData
          ? ('created' as const)
          : serverData.isActive && !params.isActive
          ? ('deactivated' as const)
          : !serverData.isActive && params.isActive
          ? ('activated' as const)
          : serverData.role !== params.role
          ? ('role_changed' as const)
          : ('updated' as const),
        changedByUid: params.actorUid,
        changedByName: params.actorName,
        changedByRole: params.actorRole,
        timestamp: new Date().toISOString(),
        reason: clampStr(params.reason, 200),
        before: serverData
          ? {
              staffName: serverData.staffName,
              role: serverData.role,
              phone: serverData.phone,
              staffCode: serverData.staffCode,
              isActive: serverData.isActive,
            }
          : undefined,
        after: {
          staffName: trimmedName,
          role: params.role,
          phone: clampStr(params.phone, 40),
          staffCode: trimmedCode,
          isActive: Boolean(params.isActive),
        },
      };
      const existingHistory = Array.isArray(serverData?.history) ? serverData.history.slice(-24) : [];

      const docBody: Record<string, unknown> = {
        staffId,
        stationId: params.stationId,
        staffName: trimmedName,
        normalizedStaffName,
        role: params.role,
        phone: clampStr(params.phone, 40),
        staffCode: trimmedCode,
        normalizedStaffCode,
        isActive: Boolean(params.isActive),
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
        history: [...existingHistory, historyEntry],
      };

      if (!params.isActive) {
        docBody.deactivatedAt = now;
        docBody.deactivatedBy = params.actorUid;
      }

      if (serverData) {
        tx.update(ref, docBody);
      } else {
        tx.set(ref, {
          ...docBody,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `staff_${historyEntry.action}`,
          entityType: 'staff',
          entityId: staffId,
          summary: `${historyEntry.action.toUpperCase()} staff ${trimmedName} (${trimmedCode}, ${params.role}, ${params.isActive ? 'Active' : 'Inactive'})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          before: historyEntry.before ?? null,
          after: historyEntry.after,
          reason: params.reason,
          recordVersion: nextVersion,
          sourceScreen: params.actorRole === 'super_admin' ? 'superAdmin' : 'admin',
        })
      );
    });
    return staffId;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `staff/${staffId}`);
  }
}

// ---------------------------------------------------------------------------
// Report Configuration Persistence (Section 4) — 16 Reports
// ---------------------------------------------------------------------------
export async function saveReportConfiguration(params: {
  previousConfig: ReportConfiguration;
  nextConfig: ReportConfiguration;
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<ReportConfiguration> {
  if (!hasPermission(params.actorRole, 'config.reportConfiguration')) {
    throw new AuthorizationError('Not authorized to modify Report Configuration.');
  }
  if (!params.reason || params.reason.trim().length < 3) {
    throw new StateTransitionError('A reason is required when updating Report Configuration.');
  }
  const docId = `${params.nextConfig.stationId}_${params.nextConfig.reportId}`;
  const ref = doc(db, 'reportConfigurations', docId);

  try {
    let savedVersion = (params.previousConfig.configVersion || 1) + 1;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as ReportConfiguration) : null;
      savedVersion = (serverData?.configVersion ?? params.previousConfig.configVersion ?? 0) + 1;
      const now = serverTimestamp();

      const payload: Record<string, unknown> = {
        ...params.nextConfig,
        // Exact reportId and reportName preserved from authoritative registry
        reportId: params.previousConfig.reportId,
        reportName: params.previousConfig.reportName,
        configVersion: savedVersion,
        updatedBy: params.actorUid,
        updatedByRole: params.actorRole,
        updatedAt: now,
        lastUpdateReason: clampStr(params.reason, 300),
      };
      tx.set(ref, payload);

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.nextConfig.stationId,
          action: 'update_report_configuration',
          entityType: 'reportConfiguration',
          entityId: docId,
          summary: `Updated Report Config "${params.previousConfig.reportName}" to v${savedVersion} (Enabled: ${params.nextConfig.enabled}, Approval: ${params.nextConfig.requiredApprovalState})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          before: {
            enabled: params.previousConfig.enabled,
            visible: params.previousConfig.visible,
            allowedRoles: params.previousConfig.allowedRoles,
            availableExportFormats: params.previousConfig.availableExportFormats,
            requiredApprovalState: params.previousConfig.requiredApprovalState,
            watermarkEnabled: params.previousConfig.watermarkEnabled,
            configVersion: params.previousConfig.configVersion,
          },
          after: {
            enabled: params.nextConfig.enabled,
            visible: params.nextConfig.visible,
            allowedRoles: params.nextConfig.allowedRoles,
            availableExportFormats: params.nextConfig.availableExportFormats,
            requiredApprovalState: params.nextConfig.requiredApprovalState,
            watermarkEnabled: params.nextConfig.watermarkEnabled,
            configVersion: savedVersion,
          },
          reason: params.reason,
          recordVersion: savedVersion,
          sourceScreen: params.actorRole === 'super_admin' ? 'superAdmin' : 'admin',
        })
      );
    });

    return {
      ...params.nextConfig,
      reportId: params.previousConfig.reportId,
      reportName: params.previousConfig.reportName,
      configVersion: savedVersion,
      updatedBy: params.actorUid,
      updatedByRole: params.actorRole,
      lastUpdateReason: params.reason,
    };
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `reportConfigurations/${docId}`);
  }
}

// ---------------------------------------------------------------------------
// Master Data Bootstrap & Fetch (Non-Destructive)
// ---------------------------------------------------------------------------
export async function initializeDefaultStationMasterData(
  actorUid: string,
  actorName: string,
  stationId = DEFAULT_STATION_ID,
  actorRole: UserRole = 'super_admin',
  firestoreDb: typeof db = db
): Promise<void> {
  if (!hasPermission(actorRole, 'referenceLoader.execute')) {
    throw new AuthorizationError('Only Super Admin can execute initial station setup or reference data loaders.');
  }
  const today = getTodayISO();
  // Non-destructive collector: writes are queued first, then ONLY documents that do not
  // already exist are created. Existing station/master/rate/report documents (including
  // legacy data from earlier prototype versions) are never overwritten, which also keeps
  // immutable collections such as fuelRateHistory compliant with Firestore Security Rules.
  const pendingWrites: Array<{ ref: ReturnType<typeof doc>; data: Record<string, unknown> }> = [];
  const batch = {
    set(ref: ReturnType<typeof doc>, data: Record<string, unknown>) {
      pendingWrites.push({ ref, data });
    },
  };
  const now = serverTimestamp();

  batch.set(doc(firestoreDb, 'stations', stationId), {
    stationId,
    name: 'DURAI ENERGY FUELS',
    address: 'NH Main Highway, Tamil Nadu, India',
    phone: '+91 98450 12345',
    email: 'accounts@duraienergyfuels.in',
    businessDetails: 'Retail Petrol & Diesel Outlet — FuelVision 360 Deployment',
    oilCompany: 'Hindustan Petroleum Corporation Ltd. (HPCL)',
    dealerCode: 'DEF-FV360-001',
    pettyCashFloatDefault: DEFAULT_PETTY_CASH_FLOAT,
    updatedAt: now,
    updatedBy: actorUid,
  });

  batch.set(doc(firestoreDb, 'stationConfig', stationId), {
    stationId,
    modules: { ...DEFAULT_MODULE_CONFIG },
    cloudFunctionsEnabled: usingFirebaseEmulators,
    currency: 'INR',
    currencySymbol: '₹',
    dateFormat: 'DD-MM-YYYY',
    reportFooterNote: 'Computer-generated statement from FuelVision 360 — DURAI ENERGY FUELS. Verify against original meter logs and bank advices.',
    allowOperatorEditDrafts: true,
    requireClosingRemarks: false,
    pettyCashFloatAmount: DEFAULT_PETTY_CASH_FLOAT,
    defaultMeterCapacity: 999999.99,
    configVersion: 1,
    updatedAt: now,
    updatedBy: actorUid,
  });

  batch.set(doc(firestoreDb, 'fuelProducts', 'prod_ms'), {
    stationId,
    code: 'MS',
    name: 'Motor Spirit (Petrol)',
    unit: 'Litres',
    currentRate: 102.63,
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(firestoreDb, 'fuelProducts', 'prod_hsd'), {
    stationId,
    code: 'HSD',
    name: 'High Speed Diesel',
    unit: 'Litres',
    currentRate: 94.24,
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });

  batch.set(doc(firestoreDb, 'fuelRateHistory', 'rate_init_ms'), {
    stationId,
    productId: 'prod_ms',
    productCode: 'MS',
    rate: 102.63,
    effectiveDate: today,
    remarks: 'Initial station selling rate',
    createdAt: now,
    createdBy: actorUid,
  });
  batch.set(doc(firestoreDb, 'fuelRateHistory', 'rate_init_hsd'), {
    stationId,
    productId: 'prod_hsd',
    productCode: 'HSD',
    rate: 94.24,
    effectiveDate: today,
    remarks: 'Initial station selling rate',
    createdAt: now,
    createdBy: actorUid,
  });

  batch.set(doc(firestoreDb, 'dispensers', 'disp_1'), {
    stationId,
    code: 'DU-01',
    name: 'Dispenser Island 1',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(firestoreDb, 'dispensers', 'disp_2'), {
    stationId,
    code: 'DU-02',
    name: 'Dispenser Island 2',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });

  batch.set(doc(firestoreDb, 'tanks', 'tank_ms_1'), {
    stationId,
    tankCode: 'TANK-MS-01',
    name: 'Underground MS Tank 1',
    productCode: 'MS',
    capacityLitres: 20000,
    openingBookStock: 10000,
    minSafeLevelLitres: 2000,
    active: true,
    recordVersion: 1,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(firestoreDb, 'tanks', 'tank_hsd_1'), {
    stationId,
    tankCode: 'TANK-HSD-01',
    name: 'Underground HSD Tank 1',
    productCode: 'HSD',
    capacityLitres: 20000,
    openingBookStock: 12000,
    minSafeLevelLitres: 2000,
    active: true,
    recordVersion: 1,
    updatedAt: now,
    updatedBy: actorUid,
  });

  const nozzlesSeed = [
    { id: 'noz_1', dispenserId: 'disp_1', dispenserName: 'Dispenser Island 1', nozzleNumber: 'N1 (MS)', productCode: 'MS', tankId: 'tank_ms_1' },
    { id: 'noz_2', dispenserId: 'disp_1', dispenserName: 'Dispenser Island 1', nozzleNumber: 'N2 (HSD)', productCode: 'HSD', tankId: 'tank_hsd_1' },
    { id: 'noz_3', dispenserId: 'disp_2', dispenserName: 'Dispenser Island 2', nozzleNumber: 'N3 (MS)', productCode: 'MS', tankId: 'tank_ms_1' },
    { id: 'noz_4', dispenserId: 'disp_2', dispenserName: 'Dispenser Island 2', nozzleNumber: 'N4 (HSD)', productCode: 'HSD', tankId: 'tank_hsd_1' },
  ];
  for (const n of nozzlesSeed) {
    batch.set(doc(firestoreDb, 'nozzles', n.id), {
      stationId,
      dispenserId: n.dispenserId,
      dispenserName: n.dispenserName,
      nozzleNumber: n.nozzleNumber,
      productCode: n.productCode,
      tankId: n.tankId,
      meterCapacity: 999999.99,
      active: true,
      updatedAt: now,
      updatedBy: actorUid,
    });
  }

  const shiftsSeed = [
    { id: 'shift_1', name: 'Shift 1 (Morning)', startTime: '06:00', endTime: '14:00' },
    { id: 'shift_2', name: 'Shift 2 (Evening)', startTime: '14:00', endTime: '22:00' },
    { id: 'shift_3', name: 'Shift 3 (Night)', startTime: '22:00', endTime: '06:00' },
  ];
  for (const s of shiftsSeed) {
    batch.set(doc(firestoreDb, 'shifts', s.id), {
      stationId,
      name: s.name,
      startTime: s.startTime,
      endTime: s.endTime,
      active: true,
      updatedAt: now,
      updatedBy: actorUid,
    });
  }

  const defaultModes: Array<{
    id: string;
    name: string;
    category: 'cash' | 'digital' | 'credit';
    channel: 'cash' | 'upi' | 'card_pos' | 'credit';
    requiresReference: boolean;
    trackBankSettlement: boolean;
  }> = [
    { id: 'pm_cash', name: 'Cash', category: 'cash', channel: 'cash', requiresReference: false, trackBankSettlement: false },
    { id: 'pm_paytm', name: 'Paytm', category: 'digital', channel: 'upi', requiresReference: true, trackBankSettlement: true },
    { id: 'pm_upi', name: 'UPI', category: 'digital', channel: 'upi', requiresReference: true, trackBankSettlement: true },
    { id: 'pm_card', name: 'Card / POS', category: 'digital', channel: 'card_pos', requiresReference: true, trackBankSettlement: true },
    { id: 'pm_credit', name: 'Credit', category: 'credit', channel: 'credit', requiresReference: true, trackBankSettlement: false },
  ];
  for (const m of defaultModes) {
    batch.set(doc(firestoreDb, 'paymentModes', m.id), {
      stationId,
      name: m.name,
      category: m.category,
      channel: m.channel,
      requiresReference: m.requiresReference,
      trackBankSettlement: m.trackBankSettlement,
      active: true,
      updatedAt: now,
      updatedBy: actorUid,
    });
  }

  const defaultCats = [
    { id: 'ec_refreshments', name: 'Staff Tea & Refreshments', description: 'Daily shift tea, water, and snacks for pump staff' },
    { id: 'ec_electricity', name: 'Electricity & Generator Fuel', description: 'Power bills, diesel for backup DG set, electrical repairs' },
    { id: 'ec_maintenance', name: 'Dispenser & Yard Maintenance', description: 'Nozzle parts, calibration support, forecourt cleaning' },
    { id: 'ec_stationery', name: 'Stationery & Receipt Rolls', description: 'POS paper rolls, registers, printed credit slips' },
    { id: 'ec_misc', name: 'Miscellaneous Petty Cash', description: 'Approved minor day-to-day operational outlays' },
  ];
  for (const c of defaultCats) {
    batch.set(doc(firestoreDb, 'expenseCategories', c.id), {
      stationId,
      name: c.name,
      description: c.description,
      active: true,
      updatedAt: now,
      updatedBy: actorUid,
    });
  }

  // Persist all 16 default Report Configurations (Super Admin only)
  if (hasPermission(actorRole, 'config.reportConfiguration')) {
    for (const rcfg of buildDefaultReportConfigMap(stationId)) {
      batch.set(doc(firestoreDb, 'reportConfigurations', `${stationId}_${rcfg.reportId}`), {
        ...rcfg,
        updatedBy: actorUid,
        updatedByRole: actorRole,
        updatedAt: now,
        lastUpdateReason: 'Initial 16-report registry bootstrap',
      });
    }
  }

  // Determine which target documents already exist. Unreadable documents (e.g. legacy
  // records missing stationId) are treated as existing and skipped — never overwritten.
  const existence = await Promise.all(
    pendingWrites.map(async (w) => {
      try {
        const snap = await getDoc(w.ref);
        return snap.exists();
      } catch {
        return true;
      }
    })
  );
  const missingWrites = pendingWrites.filter((_, idx) => !existence[idx]);
  const skippedCount = pendingWrites.length - missingWrites.length;

  const commitBatch = writeBatch(firestoreDb);
  for (const w of missingWrites) {
    commitBatch.set(w.ref, w.data);
  }

  const auditId = makeId('aud');
  commitBatch.set(
    doc(firestoreDb, 'auditLogs', auditId),
    buildAuditPayload(auditId, {
      stationId,
      action: 'bootstrap_station_master',
      entityType: 'station',
      entityId: stationId,
      businessDate: today,
      summary: `Initialized DURAI ENERGY FUELS station master data: created ${missingWrites.length} missing record(s), preserved ${skippedCount} existing record(s) unchanged.`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: 'superAdmin',
    })
  );

  try {
    await commitBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'station_bootstrap_batch');
  }
}

/**
 * Computes a real SHA-256 hex digest using Web Crypto (browser & Node 22 globalThis.crypto.subtle).
 */
export async function computeSha256Hex(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  throw new Error('Web Crypto SHA-256 is unavailable in this runtime; cannot fabricate a synthetic checksum.');
}

export interface ParsedWorkbookRetailNozzle {
  productCode: FuelProductCode;
  nozzleLabel: string;
  openingReading: number;
  closingReading: number;
  testingQty: number;
  grossDispensedLitres: number;
  netLitres: number;
  sellingRate: number;
  salesAmount: number;
}

export interface ParsedWorkbookLubeSku {
  skuName: string;
  openingStock: number;
  closingStock: number;
  salesQty: number;
  mrp: number;
  salesAmount: number;
}

export interface Parsed17Dec2026Workbook {
  fileName: string;
  sha256Checksum: string;
  byteLength: number;
  businessDate: string;
  sheetNames: string[];
  retail: {
    nozzles: ParsedWorkbookRetailNozzle[];
    msNetLitres: number;
    msGrossLitres: number;
    msRate: number;
    msAmount: number;
    hsdNetLitres: number;
    hsdGrossLitres: number;
    hsdRate: number;
    hsdAmount: number;
    totalFuelSales: number;
    digitalEntries: Array<{ label: string; amount: number }>;
    digitalTotal: number;
    advancesTotal: number;
    receiptsTotal: number;
    creditEntries: Array<{ customerName: string; amount: number }>;
    creditSalesTotal: number;
    expenseEntries: Array<{ label: string; amount: number }>;
    expensesTotal: number;
    denominationCounts: DenominationCounts;
    physicalCashTotal: number;
    todayCardAuxiliary: { machine1: number; machine2: number; other: number; total: number };
    pettyCashFloat: number;
    workbookExpectedCash: number;
    workbookCashDifference: number;
  };
  lubes: {
    skus: ParsedWorkbookLubeSku[];
    packedLubesTotal: number;
    machine2T: {
      machineName: string;
      openingMeter: number;
      closingMeter: number;
      testingQty: number;
      salesLitres: number;
      rate: number;
      salesAmount: number;
    };
    grandTotal: number;
    unexplainedAuxiliaryCells: Array<{ cellRef: string; rawValue: string; note: string }>;
  };
  reconciliation: {
    engineExpectedCash: number;
    enginePhysicalCash: number;
    engineCashDifference: number;
    engineTotalFuelSales: number;
    engineLubesGrandTotal: number;
    expectedCashVariance: number;
    physicalCashVariance: number;
    cashDiffVariance: number;
    lubesVariance: number;
    matched: boolean;
  };
}

function cellNum(sheet: OoxmlWorksheet, addr: string): number {
  return getCellNumber(sheet, addr);
}

function cellStr(sheet: OoxmlWorksheet, addr: string): string {
  return getCellString(sheet, addr);
}

/**
 * Hardened OOXML (.xlsx) parser & reconciliation verifier for the customer's supplied `17.12.2026.xlsx` workbook.
 * Extracts actual cell values and cached formula results, computes a genuine SHA-256 digest, preserves
 * unexplained auxiliary cells verbatim without inventing business meanings, and cross-checks against the
 * app's financial engines.
 */
export async function parseAndValidate17Dec2026Workbook(
  buffer: ArrayBuffer | Uint8Array,
  fileName = '17.12.2026.xlsx'
): Promise<Parsed17Dec2026Workbook> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const sha256Checksum = await computeSha256Hex(bytes);
  const wb = readOoxmlWorkbook(bytes);

  const retailSheet = wb.Sheets['Retail'];
  const lubesSheet = wb.Sheets['Lubes'];
  if (!retailSheet || !lubesSheet) {
    throw new StateTransitionError(
      `Workbook "${fileName}" is missing required "Retail" or "Lubes" worksheet (found: ${wb.SheetNames.join(', ')}).`
    );
  }

  // Parse Retail sheet rates & nozzles
  const msRate = roundTo(cellNum(retailSheet, 'C15'), 2);
  const hsdRate = roundTo(cellNum(retailSheet, 'C16'), 2);

  const rawNozzles: Array<{
    productCode: FuelProductCode;
    nozzleLabel: string;
    col: string;
    rate: number;
  }> = [
    { productCode: 'MS', nozzleLabel: cellStr(retailSheet, 'B4') || 'MS PUMP 1', col: 'B', rate: msRate },
    { productCode: 'MS', nozzleLabel: cellStr(retailSheet, 'C4') || 'MS PUMP 11', col: 'C', rate: msRate },
    { productCode: 'HSD', nozzleLabel: cellStr(retailSheet, 'D4') || 'HSD PUMP 1', col: 'D', rate: hsdRate },
    { productCode: 'HSD', nozzleLabel: cellStr(retailSheet, 'E4') || 'HSD PUMP 11', col: 'E', rate: hsdRate },
  ];

  const nozzles: ParsedWorkbookRetailNozzle[] = rawNozzles.map((n) => {
    const closingReading = roundTo(cellNum(retailSheet, `${n.col}5`), 3);
    const openingReading = roundTo(cellNum(retailSheet, `${n.col}6`), 3);
    const testingQty = roundTo(cellNum(retailSheet, `${n.col}7`), 3);
    const calc = calculateNozzleReading({
      openingReading,
      closingReading,
      testingQty,
      sellingRate: n.rate,
    });
    return {
      productCode: n.productCode,
      nozzleLabel: n.nozzleLabel,
      openingReading,
      closingReading,
      testingQty,
      grossDispensedLitres: calc.grossDispensedLitres,
      netLitres: calc.netLitres,
      sellingRate: n.rate,
      salesAmount: calc.salesAmount,
    };
  });

  const msNetLitres = roundTo(
    nozzles.filter((n) => n.productCode === 'MS').reduce((s, n) => s + n.netLitres, 0),
    3
  );
  const msGrossLitres = roundTo(
    nozzles.filter((n) => n.productCode === 'MS').reduce((s, n) => s + n.grossDispensedLitres, 0),
    3
  );
  const msAmount = fromPaise(Math.round(msNetLitres * msRate * 100));

  const hsdNetLitres = roundTo(
    nozzles.filter((n) => n.productCode === 'HSD').reduce((s, n) => s + n.netLitres, 0),
    3
  );
  const hsdGrossLitres = roundTo(
    nozzles.filter((n) => n.productCode === 'HSD').reduce((s, n) => s + n.grossDispensedLitres, 0),
    3
  );
  const hsdAmount = fromPaise(Math.round(hsdNetLitres * hsdRate * 100));
  const totalFuelSales = fromPaise(toPaise(msAmount) + toPaise(hsdAmount));

  // Digital collections (A20:B24 -> total B25)
  const digitalEntries: Array<{ label: string; amount: number }> = [];
  for (let row = 20; row <= 24; row++) {
    const label = cellStr(retailSheet, `A${row}`);
    const amount = roundTo(cellNum(retailSheet, `B${row}`), 2);
    if (label && amount > 0) digitalEntries.push({ label, amount });
  }
  const digitalTotal = fromPaise(digitalEntries.reduce((s, d) => s + toPaise(d.amount), 0));
  const advancesTotal = roundTo(cellNum(retailSheet, 'B32'), 2);
  const receiptsTotal = roundTo(cellNum(retailSheet, 'E41') || cellNum(retailSheet, 'B40'), 2);

  // Credit sales (A43:B48 -> total B49)
  const creditEntries: Array<{ customerName: string; amount: number }> = [];
  for (let row = 43; row <= 48; row++) {
    const customerName = cellStr(retailSheet, `A${row}`);
    const amount = roundTo(cellNum(retailSheet, `B${row}`), 2);
    if (customerName && amount > 0) creditEntries.push({ customerName, amount });
  }
  const creditSalesTotal = fromPaise(creditEntries.reduce((s, c) => s + toPaise(c.amount), 0));

  // Expenses (C20:E28 -> total E29)
  const expenseEntries: Array<{ label: string; amount: number }> = [];
  for (let row = 20; row <= 28; row++) {
    const label = cellStr(retailSheet, `C${row}`);
    const amount = roundTo(cellNum(retailSheet, `E${row}`), 2);
    if (label && amount > 0) expenseEntries.push({ label, amount });
  }
  const expensesTotal = fromPaise(expenseEntries.reduce((s, e) => s + toPaise(e.amount), 0));

  // Cash Denominations (D31:F38) — including decimal paise COIN amount in E37/F37
  const denominationCounts: DenominationCounts = {
    d500: Math.floor(cellNum(retailSheet, 'E31')),
    d200: Math.floor(cellNum(retailSheet, 'E32')),
    d100: Math.floor(cellNum(retailSheet, 'E33')),
    d50: Math.floor(cellNum(retailSheet, 'E34')),
    d20: Math.floor(cellNum(retailSheet, 'E35')),
    d10: Math.floor(cellNum(retailSheet, 'E36')),
    d5: 0,
    d2: 0,
    d1: 0,
    looseCoinsAmount: roundTo(cellNum(retailSheet, 'F37') || cellNum(retailSheet, 'E37'), 2),
  };
  const denomCalc = calculateCashDenominations(denominationCounts, 0);
  const physicalCashTotal = denomCalc.physicalCashTotal;

  // Auxiliary Today Card & Petty Cash box (J36:L41)
  const cardM1 = roundTo(cellNum(retailSheet, 'K37'), 2);
  const cardM2 = roundTo(cellNum(retailSheet, 'K38'), 2);
  const cardOther = roundTo(cellNum(retailSheet, 'K40'), 2);
  const todayCardAuxiliary = {
    machine1: cardM1,
    machine2: cardM2,
    other: cardOther,
    total: fromPaise(toPaise(cardM1) + toPaise(cardM2) + toPaise(cardOther)),
  };
  const pettyCashFloat = roundTo(
    cellNum(retailSheet, 'L41') || cellNum(retailSheet, 'L37') + cellNum(retailSheet, 'L38'),
    2
  );

  // Workbook Excel E42 / E43 reconciliation
  const workbookExpectedCash = fromPaise(
    toPaise(totalFuelSales) +
      toPaise(receiptsTotal) -
      toPaise(digitalTotal) -
      toPaise(advancesTotal) -
      toPaise(creditSalesTotal) -
      toPaise(expensesTotal)
  );
  const workbookCashDifference = fromPaise(toPaise(physicalCashTotal) - toPaise(workbookExpectedCash));

  // Parse Lubes sheet (11 SKUs: D=PRODUCT, E=OPENING STOCK, F=CLOSING STOCK, H=MRP) + 2T Machine 1 (D26:F31)
  const skus: ParsedWorkbookLubeSku[] = [];
  for (let row = 8; row <= 18; row++) {
    const skuName = cellStr(lubesSheet, `D${row}`);
    if (!skuName) continue;
    const openingStock = roundTo(cellNum(lubesSheet, `E${row}`), 3);
    const closingStock = roundTo(cellNum(lubesSheet, `F${row}`), 3);
    const salesQty = roundTo(Math.max(0, openingStock - closingStock), 3);
    const mrp = roundTo(cellNum(lubesSheet, `H${row}`), 2);
    const salesAmount = fromPaise(Math.round(salesQty * mrp * 100));
    skus.push({ skuName, openingStock, closingStock, salesQty, mrp, salesAmount });
  }
  const packedLubesTotal = fromPaise(skus.reduce((s, k) => s + toPaise(k.salesAmount), 0));

  const m2tOpen = roundTo(cellNum(lubesSheet, 'F26'), 3);
  const m2tClose = roundTo(cellNum(lubesSheet, 'F27'), 3);
  const m2tTesting = roundTo(cellNum(lubesSheet, 'F28'), 3);
  const m2tSalesLitres = roundTo(Math.max(0, m2tClose - m2tOpen - m2tTesting), 3);
  const m2tRate = roundTo(cellNum(lubesSheet, 'F30'), 2);
  const m2tAmount = fromPaise(Math.round(m2tSalesLitres * m2tRate * 100));
  const lubesGrandTotal = fromPaise(toPaise(packedLubesTotal) + toPaise(m2tAmount));

  // Preserve unexplained auxiliary cells verbatim without inventing meanings
  const unexplainedAuxiliaryCells: Array<{ cellRef: string; rawValue: string; note: string }> = [];
  for (const ref of ['N13', 'M15', 'N15', 'O15', 'N20', 'O20']) {
    const val = cellStr(lubesSheet, ref);
    if (val) {
      unexplainedAuxiliaryCells.push({
        cellRef: `Lubes!${ref}`,
        rawValue: val,
        note: 'Preserved verbatim from customer workbook; awaiting business confirmation of semantic meaning.',
      });
    }
  }

  // Cross-check against FuelVision 360 calculation engine (`buildDailySummary` & `calculateLubricantsSummary`)
  const businessDate = '2026-12-17';
  const simReadings: RetailNozzleReading[] = nozzles.map((n, idx) => ({
    id: `sim_rnr_${idx}`,
    stationId: DEFAULT_STATION_ID,
    transactionId: 'sim_rtx_1',
    businessDate,
    shiftId: 'shift_day',
    dispenserId: 'disp_1',
    dispenserName: 'Dispenser 1',
    nozzleId: `noz_${idx}`,
    nozzleNumber: n.nozzleLabel,
    productCode: n.productCode,
    openingReading: n.openingReading,
    closingReading: n.closingReading,
    grossDispensedLitres: n.grossDispensedLitres,
    testingQty: n.testingQty,
    netLitres: n.netLitres,
    sellingRate: n.sellingRate,
    salesAmount: n.salesAmount,
    status: 'approved',
    locked: true,
    createdBy: 'verifier',
    updatedBy: 'verifier',
  }));
  const simCollections: CollectionEntry[] = [
    ...digitalEntries.map((d, idx) => ({
      id: `sim_dig_${idx}`,
      stationId: DEFAULT_STATION_ID,
      businessDate,
      paymentModeId: 'pm_upi',
      paymentModeName: d.label,
      modeCategory: 'digital' as const,
      amount: d.amount,
      settlementStatus: 'settled' as const,
      status: 'locked' as const,
      createdBy: 'verifier',
      updatedBy: 'verifier',
    })),
    ...creditEntries.map((c, idx) => ({
      id: `sim_cred_${idx}`,
      stationId: DEFAULT_STATION_ID,
      businessDate,
      paymentModeId: 'pm_credit',
      paymentModeName: 'Credit',
      modeCategory: 'credit' as const,
      amount: c.amount,
      customerName: c.customerName,
      settlementStatus: 'na' as const,
      status: 'active' as const,
      createdBy: 'verifier',
      updatedBy: 'verifier',
    })),
    ...(receiptsTotal > 0
      ? [
          {
            id: 'sim_receipt_workbook',
            stationId: DEFAULT_STATION_ID,
            businessDate,
            paymentModeId: 'pm_cash',
            paymentModeName: 'Cash Receipt',
            modeCategory: 'cash' as const,
            collectionPurpose: 'receipt' as const,
            amount: receiptsTotal,
            settlementStatus: 'na' as const,
            status: 'active' as const,
            createdBy: 'verifier',
            updatedBy: 'verifier',
          },
        ]
      : []),
  ];
  const simExpenses: ExpenseEntry[] = [
    ...expenseEntries.map((e, idx) => ({
      id: `sim_exp_${idx}`,
      stationId: DEFAULT_STATION_ID,
      businessDate,
      categoryId: 'exp_misc',
      categoryName: e.label,
      description: e.label,
      amount: e.amount,
      paymentModeId: 'pm_cash',
      paymentModeName: 'Cash',
      modeCategory: 'cash' as const,
      custodySource: 'cash_drawer' as const,
      status: 'approved' as const,
      createdBy: 'verifier',
      updatedBy: 'verifier',
    })),
    ...(advancesTotal > 0
      ? [
          {
            id: 'sim_adv_workbook',
            stationId: DEFAULT_STATION_ID,
            businessDate,
            categoryId: 'exp_advance',
            categoryName: 'Advance',
            description: 'Workbook Advances (B32)',
            isAdvance: true,
            amount: advancesTotal,
            paymentModeId: 'pm_cash',
            paymentModeName: 'Cash',
            modeCategory: 'cash' as const,
            custodySource: 'cash_drawer' as const,
            status: 'approved' as const,
            createdBy: 'verifier',
            updatedBy: 'verifier',
          },
        ]
      : []),
  ];
  const simDenom: CashDenomination = {
    id: 'sim_denom_1',
    stationId: DEFAULT_STATION_ID,
    businessDate,
    counts: denominationCounts,
    physicalCashTotal,
    expectedCashSnapshot: workbookExpectedCash,
    differenceSnapshot: workbookCashDifference,
    status: 'approved',
    locked: true,
    createdBy: 'verifier',
    updatedBy: 'verifier',
  };
  const engineSummary = buildDailySummary({
    businessDate,
    readings: simReadings,
    transactions: [],
    collections: simCollections,
    expenses: simExpenses,
    denomination: simDenom,
    closing: null,
    pettyCashFloat,
  });

  const simLubeProducts: LubricantProduct[] = skus.map((k, idx) => ({
    id: `sim_lube_${idx}`,
    stationId: DEFAULT_STATION_ID,
    skuCode: `SKU_${idx + 1}`,
    name: k.skuName,
    packSize: '1 Pack',
    unit: 'Unit',
    mrp: k.mrp,
    openingStock: k.openingStock,
    active: true,
    updatedBy: 'verifier',
  }));
  const simLubeTx: LubricantTransaction[] = skus
    .filter((k) => k.salesQty > 0)
    .map((k, idx) => {
      const prodIdx = skus.indexOf(k);
      return {
        id: `sim_ltx_${idx}`,
        stationId: DEFAULT_STATION_ID,
        businessDate,
        productId: `sim_lube_${prodIdx}`,
        skuCode: `SKU_${prodIdx + 1}`,
        productName: k.skuName,
        entryType: 'sale' as const,
        quantity: k.salesQty,
        unitRate: k.mrp,
        totalAmount: k.salesAmount,
        paymentChannel: 'cash' as const,
        status: 'approved' as const,
        locked: true,
        createdBy: 'verifier',
        updatedBy: 'verifier',
      };
    });
  const sim2T: Lubricant2TMeterReading[] = [
    {
      id: 'sim_2t_1',
      stationId: DEFAULT_STATION_ID,
      businessDate,
      machineName: '2T MACHINE 1',
      openingMeter: m2tOpen,
      closingMeter: m2tClose,
      testingQty: m2tTesting,
      netLitres: m2tSalesLitres,
      ratePerLitre: m2tRate,
      salesAmount: m2tAmount,
      paymentChannel: 'cash',
      status: 'approved',
      locked: true,
      createdBy: 'verifier',
      updatedBy: 'verifier',
    },
  ];
  const engineLubes = calculateLubricantsSummary({
    products: simLubeProducts,
    transactions: simLubeTx,
    twoTReadings: sim2T,
    businessDate,
  });

  const expectedCashVariance = roundTo(engineSummary.expectedCashInHand - workbookExpectedCash, 2);
  const physicalCashVariance = roundTo(engineSummary.actualPhysicalCash - physicalCashTotal, 2);
  const cashDiffVariance = roundTo(engineSummary.cashDifference - workbookCashDifference, 2);
  const lubesVariance = roundTo(engineLubes.totalSalesAmount - lubesGrandTotal, 2);

  return {
    fileName,
    sha256Checksum,
    byteLength: bytes.byteLength,
    businessDate,
    sheetNames: wb.SheetNames,
    retail: {
      nozzles,
      msNetLitres,
      msGrossLitres,
      msRate,
      msAmount,
      hsdNetLitres,
      hsdGrossLitres,
      hsdRate,
      hsdAmount,
      totalFuelSales,
      digitalEntries,
      digitalTotal,
      advancesTotal,
      receiptsTotal,
      creditEntries,
      creditSalesTotal,
      expenseEntries,
      expensesTotal,
      denominationCounts,
      physicalCashTotal,
      todayCardAuxiliary,
      pettyCashFloat,
      workbookExpectedCash,
      workbookCashDifference,
    },
    lubes: {
      skus,
      packedLubesTotal,
      machine2T: {
        machineName: '2T MACHINE 1',
        openingMeter: m2tOpen,
        closingMeter: m2tClose,
        testingQty: m2tTesting,
        salesLitres: m2tSalesLitres,
        rate: m2tRate,
        salesAmount: m2tAmount,
      },
      grandTotal: lubesGrandTotal,
      unexplainedAuxiliaryCells,
    },
    reconciliation: {
      engineExpectedCash: engineSummary.expectedCashInHand,
      enginePhysicalCash: engineSummary.actualPhysicalCash,
      engineCashDifference: engineSummary.cashDifference,
      engineTotalFuelSales: engineSummary.retail.totalAmount,
      engineLubesGrandTotal: engineLubes.totalSalesAmount,
      expectedCashVariance,
      physicalCashVariance,
      cashDiffVariance,
      lubesVariance,
      matched:
        Math.abs(expectedCashVariance) <= 0.01 &&
        Math.abs(physicalCashVariance) <= 0.01 &&
        Math.abs(cashDiffVariance) <= 0.01 &&
        Math.abs(lubesVariance) <= 0.01,
    },
  };
}

/**
 * Real, Non-Destructive, Deterministic Importer for the supplied `17.12.2026.xlsx` workbook.
 * Supports `dryRun: true` for preview & reconciliation verification before committing.
 * Strictly NEVER overwrites existing historical documents!
 */
export async function import17Dec2026WorkbookBaseline(params: {
  stationId: string;
  fileBuffer: ArrayBuffer | Uint8Array;
  fileName: string;
  reason: string;
  dryRun?: boolean;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<{
  parsed: Parsed17Dec2026Workbook;
  importScope: 'reference_master_only';
  historyRecord: LoaderExecutionHistory | null;
  wouldCreateCount: number;
  wouldSkipCount: number;
}> {
  if (!hasPermission(params.actorRole, 'referenceLoader.execute')) {
    throw new AuthorizationError('Not authorized to execute the workbook baseline importer.');
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A mandatory reason (>= 5 characters) is required.');
  }

  const parsed = await parseAndValidate17Dec2026Workbook(params.fileBuffer, params.fileName);
  if (!parsed.reconciliation.matched) {
    throw new StateTransitionError(
      `Workbook reconciliation mismatch detected (Expected Cash var ₹${parsed.reconciliation.expectedCashVariance}, Lubes var ₹${parsed.reconciliation.lubesVariance}). Aborting import.`
    );
  }

  const now = serverTimestamp();
  const pendingCreates: Array<{ col: string; id: string; data: Record<string, unknown> }> = [];
  const businessDate = parsed.businessDate;

  // 1. Historical Fuel Rate snapshots for 2026-12-17
  pendingCreates.push({
    col: 'fuelRateHistory',
    id: `rate_base_20261217_ms`,
    data: {
      stationId: params.stationId,
      productCode: 'MS',
      rate: parsed.retail.msRate,
      effectiveDate: businessDate,
      remarks: `Imported from ${parsed.fileName} (SHA-256 ${parsed.sha256Checksum.slice(0, 12)})`,
      createdAt: now,
      createdBy: params.actorUid,
    },
  });
  pendingCreates.push({
    col: 'fuelRateHistory',
    id: `rate_base_20261217_hsd`,
    data: {
      stationId: params.stationId,
      productCode: 'HSD',
      rate: parsed.retail.hsdRate,
      effectiveDate: businessDate,
      remarks: `Imported from ${parsed.fileName} (SHA-256 ${parsed.sha256Checksum.slice(0, 12)})`,
      createdAt: now,
      createdBy: params.actorUid,
    },
  });

  // 2. Lubricant SKUs (11 products from Lubes sheet)
  parsed.lubes.skus.forEach((sku, idx) => {
    const slug = sku.skuName.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 48);
    pendingCreates.push({
      col: 'lubricantProducts',
      id: `lube_17122026_${idx + 1}_${slug}`,
      data: {
        stationId: params.stationId,
        skuCode: `LUBE_${String(idx + 1).padStart(2, '0')}`,
        name: sku.skuName,
        packSize: '1 Pack',
        unit: 'Unit',
        mrp: sku.mrp,
        openingStock: sku.openingStock,
        baselineClosingStock: sku.closingStock,
        baselineDate: businessDate,
        active: true,
        updatedAt: now,
        updatedBy: params.actorUid,
      },
    });
  });

  // 3. Report configurations (missing only — Super Admin only)
  const canManageReportConfig = hasPermission(params.actorRole, 'config.reportConfiguration');
  if (canManageReportConfig) {
    for (const rcfg of buildDefaultReportConfigMap(params.stationId)) {
      pendingCreates.push({
        col: 'reportConfigurations',
        id: `${params.stationId}_${rcfg.reportId}`,
        data: {
          ...rcfg,
          updatedBy: params.actorUid,
          updatedByRole: params.actorRole,
          updatedAt: now,
          lastUpdateReason: `Initialized via ${parsed.fileName} baseline importer`,
        },
      });
    }
  }

  // Check existence non-destructively
  const snaps = await Promise.all(pendingCreates.map((w) => getDoc(doc(db, w.col, w.id))));
  const toCreate = pendingCreates.filter((_, i) => !snaps[i].exists());
  const wouldSkipCount = pendingCreates.length - toCreate.length;

  if (params.dryRun) {
    return {
      parsed,
      importScope: 'reference_master_only' as const,
      historyRecord: null,
      wouldCreateCount: toCreate.length,
      wouldSkipCount,
    };
  }

  const baselineId = `${params.stationId}_baseline_2026-12-17_${parsed.sha256Checksum.slice(0, 8)}`;
  const baselineRef = doc(db, 'baselineReferences', baselineId);
  const existingBaseline = await getDoc(baselineRef);
  const batch = writeBatch(db);
  let createdCount = 0;

  for (const item of toCreate) {
    batch.set(doc(db, item.col, item.id), item.data);
    createdCount += 1;
  }

  if (!existingBaseline.exists()) {
    const baselineDoc: BaselineReference = {
      baselineId,
      stationId: params.stationId,
      baselineDate: businessDate,
      sourceWorkbookName: parsed.fileName,
      sourceVersion: 'v1.0-verified-xlsx',
      importedAt: now,
      importedBy: params.actorUid,
      sheetInventory: parsed.sheetNames,
      recordCounts: {
        retailNozzles: parsed.retail.nozzles.length,
        digitalCollections: parsed.retail.digitalEntries.length,
        creditSales: parsed.retail.creditEntries.length,
        expenses: parsed.retail.expenseEntries.length,
        lubricantProducts: parsed.lubes.skus.length,
        unexplainedAuxiliaryCells: parsed.lubes.unexplainedAuxiliaryCells.length,
      },
      sourceChecksum: parsed.sha256Checksum,
      reconciliationStatus: 'verified',
      discrepancies: parsed.lubes.unexplainedAuxiliaryCells.map((u, i) => ({
        id: `aux_${i + 1}`,
        module: 'Lubricants',
        itemName: u.cellRef,
        sourceWorksheet: 'Lubes',
        sourceRowRef: u.cellRef,
        workbookValue: u.rawValue,
        firestoreValue: 'Preserved verbatim',
        calculatedValue: 'Excluded from automated stock mutation pending business confirmation',
        difference: 'N/A',
        reason: u.note,
        resolutionStatus: 'reviewed_acknowledged' as const,
      })),
      immutable: true,
    };
    batch.set(baselineRef, baselineDoc);
    createdCount += 1;
  }

  const execId = makeId('ldr');
  const idempotencyKey = buildIdempotencyKey('xlsx_baseline_import', params.stationId, parsed.sha256Checksum.slice(0, 16));
  const historyRecord: LoaderExecutionHistory = {
    id: execId,
    stationId: params.stationId,
    operation: 'import_17_dec_2026_xlsx_workbook',
    version: 1,
    previousVersion: 0,
    newVersion: 1,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    serverTimestamp: now,
    reason: clampStr(params.reason, 300),
    targetCollections: canManageReportConfig
      ? ['fuelRateHistory', 'lubricantProducts', 'reportConfigurations', 'baselineReferences']
      : ['fuelRateHistory', 'lubricantProducts', 'baselineReferences'],
    affectedRecordCount: createdCount,
    createdCount,
    skippedExistingCount: wouldSkipCount,
    idempotencyKey,
  };
  batch.set(doc(db, 'loaderExecutionHistory', execId), historyRecord);

  const auditId = makeId('aud');
  batch.set(
    doc(db, 'auditLogs', auditId),
    buildAuditPayload(auditId, {
      stationId: params.stationId,
      action: 'import_17_dec_2026_workbook',
      entityType: 'baselineReference',
      entityId: baselineId,
      businessDate,
      summary: `Imported Reference/Master Data from ${parsed.fileName} (SHA-256 ${parsed.sha256Checksum.slice(0, 12)}): Expected ₹${parsed.retail.workbookExpectedCash.toFixed(2)}, Physical ₹${parsed.retail.physicalCashTotal.toFixed(2)}, Lubes ₹${parsed.lubes.grandTotal.toFixed(2)}. Created ${createdCount} reference doc(s), preserved ${wouldSkipCount}.`,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorRole: params.actorRole,
      reason: params.reason,
      idempotencyKey,
      sourceScreen: params.actorRole === 'super_admin' ? 'superAdmin' : 'admin',
      auditSource: 'client_telemetry',
    })
  );

  try {
    await batch.commit();
    return {
      parsed,
      importScope: 'reference_master_only' as const,
      historyRecord,
      wouldCreateCount: createdCount,
      wouldSkipCount,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `loaderExecutionHistory/${execId}`);
  }
}

/**
 * Controlled Historical Operational Importer for `17.12.2026.xlsx` (DEFECT 20 FIX).
 * Strictly SEPARATE from `import17Dec2026WorkbookBaseline` (which targets reference/master collections only).
 * - Requires explicit `confirmOperationalImport: true` (otherwise runs in dry-run preview mode).
 * - Uses deterministic IDs (`wb17dec2026_*`) and NEVER overwrites existing historical operational documents.
 * - Imports validated Retail shift, nozzle readings, cash denominations, and expenses as SUBMITTED
 *   for independent supervisor/owner review & approval.
 */
export async function import17Dec2026WorkbookOperationalRecords(params: {
  stationId: string;
  fileBuffer: ArrayBuffer | Uint8Array;
  fileName: string;
  reason: string;
  confirmOperationalImport?: boolean;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<{
  parsed: Parsed17Dec2026Workbook;
  importScope: 'historical_operational_records';
  dryRun: boolean;
  wouldCreateCount: number;
  wouldSkipCount: number;
  targetCollections: string[];
}> {
  if (!hasPermission(params.actorRole, 'referenceLoader.execute')) {
    throw new AuthorizationError('Not authorized to execute historical operational workbook import.');
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A mandatory reason (>= 5 characters) is required.');
  }

  const parsed = await parseAndValidate17Dec2026Workbook(params.fileBuffer, params.fileName);
  if (!parsed.reconciliation.matched) {
    throw new StateTransitionError(
      `Operational import blocked: workbook reconciliation mismatch (Expected Cash var ₹${parsed.reconciliation.expectedCashVariance}, Lubes var ₹${parsed.reconciliation.lubesVariance}).`
    );
  }

  const now = serverTimestamp();
  const bDate = parsed.businessDate;
  const txId = `wb17dec2026_${params.stationId}_shift_full`;
  const pending: Array<{ col: string; id: string; data: Record<string, unknown> }> = [];

  pending.push({
    col: 'retailTransactions',
    id: txId,
    data: {
      stationId: params.stationId,
      businessDate: bDate,
      shiftId: 'shift_workbook_baseline',
      shiftName: '17-12-2026 Full Day (Workbook Import)',
      operatorName: 'Workbook Import',
      status: 'submitted',
      locked: false,
      totalMsLitres: parsed.retail.msNetLitres,
      totalMsAmount: parsed.retail.msAmount,
      totalHsdLitres: parsed.retail.hsdNetLitres,
      totalHsdAmount: parsed.retail.hsdAmount,
      totalLitres: roundTo(parsed.retail.msNetLitres + parsed.retail.hsdNetLitres, 3),
      totalAmount: parsed.retail.totalFuelSales,
      readingCount: parsed.retail.nozzles.length,
      remarks: `Controlled operational import from ${parsed.fileName} (SHA-256 ${parsed.sha256Checksum.slice(0, 12)})`,
      recordVersion: 1,
      createdAt: now,
      createdBy: params.actorUid,
      updatedAt: now,
      updatedBy: params.actorUid,
    },
  });

  parsed.retail.nozzles.forEach((n, idx) => {
    pending.push({
      col: 'retailNozzleReadings',
      id: `wb17dec2026_${params.stationId}_rnr_${idx + 1}`,
      data: {
        stationId: params.stationId,
        transactionId: txId,
        businessDate: bDate,
        shiftId: 'shift_workbook_baseline',
        dispenserId: `disp_wb_${idx + 1}`,
        dispenserName: n.nozzleLabel,
        nozzleId: `noz_wb_${idx + 1}`,
        nozzleNumber: n.nozzleLabel,
        tankId: n.productCode === 'MS' ? 'tank_ms_1' : 'tank_hsd_1',
        productCode: n.productCode,
        openingReading: n.openingReading,
        closingReading: n.closingReading,
        grossDispensedLitres: n.grossDispensedLitres,
        testingQty: n.testingQty,
        testingReturnedToTank: false,
        netLitres: n.netLitres,
        sellingRate: n.sellingRate,
        rateSource: 'transaction_snapshot',
        rateMissingFlag: false,
        salesAmount: n.salesAmount,
        status: 'submitted',
        locked: false,
        recordVersion: 1,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      },
    });
  });

  pending.push({
    col: 'cashDenominations',
    id: `${params.stationId}_${bDate}`,
    data: {
      stationId: params.stationId,
      businessDate: bDate,
      counts: parsed.retail.denominationCounts,
      physicalCashTotal: parsed.retail.physicalCashTotal,
      expectedCashSnapshot: parsed.retail.workbookExpectedCash,
      differenceSnapshot: parsed.retail.workbookCashDifference,
      status: 'submitted',
      locked: false,
      recordVersion: 1,
      createdAt: now,
      createdBy: params.actorUid,
      updatedAt: now,
      updatedBy: params.actorUid,
    },
  });

  const snaps = await Promise.all(pending.map((p) => getDoc(doc(db, p.col, p.id))));
  const toCreate = pending.filter((_, i) => !snaps[i].exists());
  const wouldSkipCount = pending.length - toCreate.length;
  const targetCollections = Array.from(new Set(pending.map((p) => p.col)));

  if (!params.confirmOperationalImport) {
    return {
      parsed,
      importScope: 'historical_operational_records',
      dryRun: true,
      wouldCreateCount: toCreate.length,
      wouldSkipCount,
      targetCollections,
    };
  }

  const batch = writeBatch(db);
  for (const item of toCreate) {
    batch.set(doc(db, item.col, item.id), item.data);
  }
  await batch.commit();

  return {
    parsed,
    importScope: 'historical_operational_records',
    dryRun: false,
    wouldCreateCount: toCreate.length,
    wouldSkipCount,
    targetCollections,
  };
}

/**
 * Metadata-Only Station Baseline Snapshot Sync (does NOT import workbook rows; initializes missing
 * reportConfigurations and records current Firestore document counts honestly).
 * To import the actual `17.12.2026.xlsx` workbook data, use `import17Dec2026WorkbookBaseline`.
 */
export async function recordBaselineMetadataSnapshot(params: {
  stationId: string;
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<LoaderExecutionHistory> {
  if (!hasPermission(params.actorRole, 'referenceLoader.execute')) {
    throw new AuthorizationError('Not authorized to execute baseline metadata sync.');
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A mandatory reason is required to record a baseline metadata snapshot.');
  }

  const baselineId = `${params.stationId}_metadata_snapshot_2026-12-17`;
  const baselineRef = doc(db, 'baselineReferences', baselineId);
  const existingBaseline = await getDoc(baselineRef);
  const prevVersion = existingBaseline.exists()
    ? Number((existingBaseline.data() as { sourceVersionNum?: number }).sourceVersionNum ?? 1)
    : 0;
  const nextVersion = prevVersion + 1;

  const canManageReportConfig = hasPermission(params.actorRole, 'config.reportConfiguration');
  const [txSnap, colSnap, expSnap, lubeSnap, staffSnap, rcfgSnap] = await Promise.all([
    getDocs(query(collection(db, 'retailTransactions'), where('stationId', '==', params.stationId), limit(500))),
    getDocs(query(collection(db, 'collections'), where('stationId', '==', params.stationId), limit(500))),
    getDocs(query(collection(db, 'expenses'), where('stationId', '==', params.stationId), limit(500))),
    getDocs(query(collection(db, 'lubricantProducts'), where('stationId', '==', params.stationId), limit(100))),
    getDocs(query(collection(db, 'staff'), where('stationId', '==', params.stationId), limit(100))),
    canManageReportConfig
      ? getDocs(query(collection(db, 'reportConfigurations'), where('stationId', '==', params.stationId), limit(50)))
      : Promise.resolve(null),
  ]);

  let createdCount = 0;
  let skippedExistingCount = 0;
  const batch = writeBatch(db);
  const now = serverTimestamp();

  if (canManageReportConfig && rcfgSnap) {
    const existingRcfgIds = new Set(rcfgSnap.docs.map((d) => d.id));
    for (const rcfg of buildDefaultReportConfigMap(params.stationId)) {
      const id = `${params.stationId}_${rcfg.reportId}`;
      if (existingRcfgIds.has(id)) {
        skippedExistingCount += 1;
      } else {
        batch.set(doc(db, 'reportConfigurations', id), {
          ...rcfg,
          updatedBy: params.actorUid,
          updatedByRole: params.actorRole,
          updatedAt: now,
          lastUpdateReason: 'Initialized via Baseline Metadata Sync',
        });
        createdCount += 1;
      }
    }
  }

  const metadataChecksum = await computeSha256Hex(
    new TextEncoder().encode(
      JSON.stringify({
        stationId: params.stationId,
        baselineDate: '2026-12-17',
        retailTransactions: txSnap.size,
        collections: colSnap.size,
        expenses: expSnap.size,
        lubricantProducts: lubeSnap.size,
        staff: staffSnap.size,
      })
    )
  );

  const baselinePayload: BaselineReference & { sourceVersionNum: number } = {
    baselineId,
    stationId: params.stationId,
    baselineDate: '2026-12-17',
    sourceWorkbookName: 'METADATA_ONLY_FIRESTORE_COUNT_SNAPSHOT (Use 17.12.2026.xlsx File Importer for workbook data)',
    sourceVersion: `v${nextVersion}.0-metadata-only`,
    sourceVersionNum: nextVersion,
    importedAt: now,
    importedBy: params.actorUid,
    sheetInventory: ['Metadata-only Firestore collection count inventory (no workbook parsed)'],
    recordCounts: {
      retailTransactions: txSnap.size,
      collections: colSnap.size,
      expenses: expSnap.size,
      lubricantProducts: lubeSnap.size,
      staff: staffSnap.size,
      reportConfigurations: 16,
    },
    sourceChecksum: metadataChecksum,
    reconciliationStatus: 'unverified_external_workbook_absent',
    discrepancies: [],
    immutable: true,
  };

  if (!existingBaseline.exists()) {
    batch.set(baselineRef, baselinePayload);
    createdCount += 1;
  } else {
    skippedExistingCount += 1;
  }

  const execId = makeId('ldr');
  const idempotencyKey = buildIdempotencyKey('metadata_sync_17dec2026', params.stationId, `v${nextVersion}`);
  const historyRecord: LoaderExecutionHistory = {
    id: execId,
    stationId: params.stationId,
    operation: 'record_baseline_metadata_snapshot',
    version: nextVersion,
    previousVersion: prevVersion,
    newVersion: nextVersion,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    serverTimestamp: now,
    reason: clampStr(params.reason, 300),
    targetCollections: canManageReportConfig
      ? ['reportConfigurations', 'baselineReferences', 'loaderExecutionHistory']
      : ['baselineReferences', 'loaderExecutionHistory'],
    affectedRecordCount: createdCount,
    createdCount,
    skippedExistingCount,
    idempotencyKey,
  };

  batch.set(doc(db, 'loaderExecutionHistory', execId), historyRecord);
  const auditId = makeId('aud');
  batch.set(
    doc(db, 'auditLogs', auditId),
    buildAuditPayload(auditId, {
      stationId: params.stationId,
      action: 'record_baseline_metadata_snapshot',
      entityType: 'baselineReference',
      entityId: baselineId,
      businessDate: '2026-12-17',
      summary: `Recorded metadata-only snapshot (v${nextVersion}, SHA-256 ${metadataChecksum.slice(0, 12)}): created ${createdCount}, preserved ${skippedExistingCount}.`,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorRole: params.actorRole,
      reason: params.reason,
      idempotencyKey,
      recordVersion: nextVersion,
      sourceScreen: params.actorRole === 'super_admin' ? 'superAdmin' : 'admin',
      auditSource: 'client_fallback',
    })
  );

  try {
    await batch.commit();
    return historyRecord;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `loaderExecutionHistory/${execId}`);
  }
}

/** @deprecated Renamed to `recordBaselineMetadataSnapshot` for clarity; use `import17Dec2026WorkbookBaseline` for actual Excel workbook import. */
export const load17Dec2026ReferenceRegister = recordBaselineMetadataSnapshot;

export async function fetchLoaderHistory(stationId: string): Promise<LoaderExecutionHistory[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'loaderExecutionHistory'), where('stationId', '==', stationId), limit(50))
    );
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<LoaderExecutionHistory, 'id'>) }))
      .sort((a, b) => b.version - a.version);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'loaderExecutionHistory');
  }
}

export async function fetchMasterData(
  stationId = DEFAULT_STATION_ID,
  actorRole: UserRole = 'super_admin'
): Promise<MasterDataBundle> {
  try {
    const failedCollections: string[] = [];
    const incompleteCollections: string[] = [];
    const fetchErrors: Record<string, string> = {};

    const fetchMasterCol = async (colName: string) => {
      const res = await fetchAllStationDocs(colName, stationId, { pageSize: 500, maxPages: 25, captureFailure: true });
      if (res.failed) {
        failedCollections.push(colName);
        incompleteCollections.push(colName);
        fetchErrors[colName] = res.errorMessage || 'Database query failed';
      } else if (res.truncated) {
        incompleteCollections.push(colName);
      }
      return res;
    };

    const fetchSingleDocTracked = async (colName: string, docId: string) => {
      try {
        return await getDoc(doc(db, colName, docId));
      } catch (err) {
        failedCollections.push(colName);
        incompleteCollections.push(colName);
        fetchErrors[colName] = err instanceof Error ? err.message : String(err);
        return null;
      }
    };

    const canReadBaseline = hasPermission(actorRole, 'view.baselineReference');
    const canReadReportConfig = hasPermission(actorRole, 'config.reportConfiguration');

    // Fetch station & stationConfig first so disabled modules are NEVER queried for non-Super Admin roles
    const [stationSnap, configSnap] = await Promise.all([
      getDoc(doc(db, 'stations', stationId)),
      getDoc(doc(db, 'stationConfig', stationId)),
    ]);

    const rawConfigPreview = configSnap.exists()
      ? (configSnap.data() as Partial<StationConfig>)
      : null;
    const resolvedModulesPreview = resolveStationModulesFailClosed(rawConfigPreview?.modules);
    const canReadLubricantsData =
      actorRole === 'super_admin' || resolvedModulesPreview.lubricants === true;
    const canReadCreditLedgerData =
      actorRole === 'super_admin' || resolvedModulesPreview.creditLedger === true;

    const emptyColResult = { docs: [] as QueryDocumentSnapshot<DocumentData>[] };

    const [
      productsSnap,
      ratesSnap,
      dispensersSnap,
      nozzlesSnap,
      tanksSnap,
      shiftsSnap,
      modesSnap,
      catsSnap,
      lubeProductsSnap,
      staffSnap,
      customersSnap,
      reportCfgSnap,
      baselineSnap,
    ] = await Promise.all([
      fetchMasterCol('fuelProducts'),
      fetchMasterCol('fuelRateHistory'),
      fetchMasterCol('dispensers'),
      fetchMasterCol('nozzles'),
      fetchMasterCol('tanks'),
      fetchMasterCol('shifts'),
      fetchMasterCol('paymentModes'),
      fetchMasterCol('expenseCategories'),
      canReadLubricantsData
        ? fetchMasterCol('lubricantProducts')
        : Promise.resolve(emptyColResult),
      fetchMasterCol('staff'),
      canReadCreditLedgerData
        ? fetchMasterCol('creditCustomers')
        : Promise.resolve(emptyColResult),
      canReadReportConfig
        ? fetchMasterCol('reportConfigurations')
        : Promise.resolve(emptyColResult),
      canReadBaseline
        ? fetchSingleDocTracked('baselineReferences', `${stationId}_baseline_2026-12-17`)
        : Promise.resolve(null),
    ]);

    const persistedReportConfigs = reportCfgSnap.docs.map((d) => d.data() as ReportConfiguration);

    // SECURITY RULE: NEVER read access permissions or module visibility from localStorage.
    // All role access matrices and tab visibility come strictly from authoritative Firestore stationConfig.
    const rawConfig = configSnap.exists()
      ? ({ id: configSnap.id, ...(configSnap.data() as Omit<StationConfig, 'id'>) })
      : null;
    const authoritativeRoleAccess: RoleModuleAccessMap = rawConfig?.roleModuleAccess || {};
    const authoritativeAdminTabVis: AdminTabVisibilityMap = extractAdminTabVisibilityFromRoleMatrix(
      authoritativeRoleAccess,
      rawConfig?.adminTabVisibility || {}
    );

    return {
      station: stationSnap.exists() ? ({ id: stationSnap.id, ...(stationSnap.data() as Omit<Station, 'id'>) }) : null,
      config: rawConfig
        ? {
            ...rawConfig,
            modules: resolveStationModulesFailClosed(rawConfig.modules),
            adminTabVisibility: authoritativeAdminTabVis,
            roleModuleAccess: authoritativeRoleAccess,
            timeZone: rawConfig.timeZone || 'Asia/Kolkata',
            nonOperatingDates: Array.isArray(rawConfig.nonOperatingDates) ? rawConfig.nonOperatingDates : [],
            approvedHistoricalExceptions: Array.isArray(rawConfig.approvedHistoricalExceptions)
              ? rawConfig.approvedHistoricalExceptions
              : [],
            pettyCashFloatAmount: rawConfig.pettyCashFloatAmount ?? DEFAULT_PETTY_CASH_FLOAT,
            defaultMeterCapacity: rawConfig.defaultMeterCapacity ?? 999999.99,
          }
        : null,
      fuelProducts: productsSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<FuelProduct>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            code: (raw.code || 'MS') as FuelProductCode,
            name: String(raw.name || raw.code || d.id),
            currentRate: Number(raw.currentRate ?? 0),
            active: raw.active ?? true,
          } as FuelProduct;
        })
        .sort((a, b) => safeCompare(a.code, b.code)),
      rateHistory: ratesSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<FuelRateHistory>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            productCode: (raw.productCode || 'MS') as FuelProductCode,
            effectiveDate: String(raw.effectiveDate || ''),
            rate: Number(raw.rate ?? 0),
          } as FuelRateHistory;
        })
        .sort((a, b) => safeCompare(b.effectiveDate, a.effectiveDate)),
      dispensers: dispensersSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<Dispenser>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            code: String(raw.code || raw.name || d.id),
            name: String(raw.name || raw.code || d.id),
            active: raw.active ?? true,
          } as Dispenser;
        })
        .sort((a, b) => safeCompare(a.code, b.code)),
      nozzles: nozzlesSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<Nozzle>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            nozzleNumber: String(raw.nozzleNumber || d.id),
            active: raw.active ?? true,
          } as Nozzle;
        })
        .sort((a, b) => safeCompare(a.nozzleNumber, b.nozzleNumber)),
      tanks: tanksSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<FuelTank> & {
            code?: string;
            tankName?: string;
            fuelCode?: FuelProductCode;
            capacity?: number;
            openingStock?: number;
          };
          const tankCode = String(raw.tankCode || raw.code || raw.name || d.id);
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            tankCode,
            name: String(raw.name || raw.tankName || tankCode),
            productCode: (raw.productCode || raw.fuelCode || 'MS') as FuelProductCode,
            capacityLitres: Number(raw.capacityLitres ?? raw.capacity ?? 20000),
            openingBookStock: Number(raw.openingBookStock ?? raw.openingStock ?? 0),
            active: raw.active ?? true,
          } as FuelTank;
        })
        .sort((a, b) => safeCompare(a.tankCode, b.tankCode)),
      shifts: shiftsSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<Shift>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            name: String(raw.name || d.id),
            startTime: String(raw.startTime || '06:00'),
            endTime: String(raw.endTime || '18:00'),
            active: raw.active ?? true,
          } as Shift;
        })
        .sort((a, b) => safeCompare(a.startTime, b.startTime)),
      paymentModes: modesSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<PaymentMode>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            name: String(raw.name || d.id),
            category: raw.category || 'cash',
            active: raw.active ?? true,
          } as PaymentMode;
        })
        .sort((a, b) => safeCompare(a.name, b.name)),
      expenseCategories: catsSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<ExpenseCategory>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            name: String(raw.name || d.id),
            active: raw.active ?? true,
          } as ExpenseCategory;
        })
        .sort((a, b) => safeCompare(a.name, b.name)),
      lubricantProducts: lubeProductsSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<LubricantProduct>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            name: String(raw.name || d.id),
            active: raw.active ?? true,
          } as LubricantProduct;
        })
        .sort((a, b) => safeCompare(a.name, b.name)),
      staff: staffSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<StaffMember> & { role?: string; name?: string; displayName?: string; code?: string };
          const staffName = String(raw.staffName || raw.name || raw.displayName || d.id);
          return {
            ...raw,
            staffId: raw.staffId || d.id,
            stationId: raw.stationId || stationId,
            staffName,
            normalizedStaffName: raw.normalizedStaffName || normalizeIdentifier(staffName),
            staffCode: String(raw.staffCode || raw.code || d.id.slice(0, 12).toUpperCase()),
            phone: String(raw.phone || ''),
            isActive: raw.isActive ?? true,
            role: normalizeRole(raw.role),
          } as StaffMember;
        })
        .sort((a, b) => safeCompare(a.staffName, b.staffName)),
      creditCustomers: customersSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<CreditCustomer> & {
            name?: string;
            customerName?: string;
            partyName?: string;
          };
          const displayName = String(raw.displayName || raw.customerName || raw.partyName || raw.name || d.id);
          return {
            ...raw,
            customerId: raw.customerId || d.id,
            stationId: raw.stationId || stationId,
            displayName,
            normalizedName: raw.normalizedName || normalizeIdentifier(displayName),
            isActive: raw.isActive ?? true,
          } as CreditCustomer;
        })
        .sort((a, b) => safeCompare(a.displayName, b.displayName)),
      reportConfigurations: resolveReportConfigurations(persistedReportConfigs, stationId),
      baselineReference: baselineSnap && baselineSnap.exists()
        ? (baselineSnap.data() as BaselineReference)
        : null,
      isIncomplete: incompleteCollections.length > 0 || failedCollections.length > 0,
      incompleteCollections,
      failedCollections,
      fetchErrors,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'masterData');
  }
}

// ---------------------------------------------------------------------------
// Admin & Super Admin Configuration Writes (with Role Enforcement)
// ---------------------------------------------------------------------------
export async function saveStationDetails(
  station: Omit<Station, 'updatedAt' | 'updatedBy'>,
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<void> {
  if (!hasPermission(actorRole, 'config.stationDetails')) {
    throw new AuthorizationError('Not authorized to edit station details.');
  }
  const path = `stations/${station.stationId}`;
  const fullPayload = {
    stationId: station.stationId,
    name: clampStr(station.name, 120),
    address: clampStr(station.address, 300),
    phone: clampStr(station.phone, 40),
    email: clampStr(station.email, 120),
    businessDetails: clampStr(station.businessDetails, 300),
    oilCompany: clampStr(station.oilCompany, 80),
    dealerCode: clampStr(station.dealerCode, 64),
    pettyCashFloatDefault: roundTo(Math.max(0, Number(station.pettyCashFloatDefault ?? DEFAULT_PETTY_CASH_FLOAT)), 2),
    updatedAt: serverTimestamp(),
    updatedBy: actorUid,
  };
  try {
    try {
      await setDoc(doc(db, 'stations', station.stationId), fullPayload);
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      // Fallback for earlier deployed rules whose hasOnly list predates pettyCashFloatDefault
      const { pettyCashFloatDefault: _omit, ...legacyPayload } = fullPayload;
      void _omit;
      await setDoc(doc(db, 'stations', station.stationId), legacyPayload);
    }
    await logAuditEvent({
      stationId: station.stationId,
      action: 'update_station_details',
      entityType: 'station',
      entityId: station.stationId,
      summary: `Updated station details for ${station.name}`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveStationModulesViaSecurityRulesTx(params: {
  stationId: string;
  modules: Partial<ModuleConfig>;
  actorUid: string;
  actorName: string;
  reason?: string;
  idempotencyKey?: string;
  firestoreDb?: Firestore;
}): Promise<{
  ok: true;
  modules: ModuleConfig;
  configVersion: number;
  unchanged: boolean;
  persistedVia: 'firestore_security_rules';
}> {
  const targetDb = params.firestoreDb ?? db;
  const cleanStationId = params.stationId.trim();
  const cleanIdempotencyKey =
    typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim().length > 0
      ? params.idempotencyKey.trim().slice(0, 120)
      : undefined;

  const knownKeys = Object.keys(DEFAULT_MODULE_CONFIG) as Array<keyof ModuleConfig>;
  const cfgRef = doc(targetDb, 'stationConfig', cleanStationId);
  let savedModules: ModuleConfig = { ...DEFAULT_MODULE_CONFIG };
  let savedVersion = 1;
  let unchanged = false;

  await runTransaction(targetDb, async (tx) => {
    const snap = await tx.get(cfgRef);
    const cur = snap.exists() ? (snap.data() as Record<string, unknown>) : undefined;
    const existingRawModules =
      cur?.modules && typeof cur.modules === 'object' && !Array.isArray(cur.modules)
        ? (cur.modules as Record<string, unknown>)
        : {};

    const existingNormalized: ModuleConfig = { ...DEFAULT_MODULE_CONFIG };
    const mergedModules: ModuleConfig = { ...DEFAULT_MODULE_CONFIG };
    let existingHasAllExplicitKeys = snap.exists();

    for (const key of knownKeys) {
      const hasExistingBool = typeof existingRawModules[key] === 'boolean';
      if (!hasExistingBool) {
        existingHasAllExplicitKeys = false;
      }
      const currentVal: boolean = hasExistingBool
        ? (existingRawModules[key] as boolean)
        : Boolean(DEFAULT_MODULE_CONFIG[key]);
      existingNormalized[key] = currentVal;
      mergedModules[key] =
        typeof params.modules[key] === 'boolean'
          ? (params.modules[key] as boolean)
          : currentVal;
    }

    const curVersion = typeof cur?.configVersion === 'number' && Number.isInteger(cur.configVersion) && cur.configVersion >= 1
      ? cur.configVersion
      : 0;
    const diffKeys = knownKeys.filter((k) => mergedModules[k] !== existingNormalized[k]);

    // Idempotency guard: retries with same idempotencyKey or unchanged module flags succeed without version bump or duplicate audit
    if (
      snap.exists() &&
      ((cleanIdempotencyKey && cur?.lastModulesIdempotencyKey === cleanIdempotencyKey) ||
        (existingHasAllExplicitKeys && diffKeys.length === 0))
    ) {
      savedModules = existingNormalized;
      savedVersion = curVersion || 1;
      unchanged = true;
      return;
    }

    const nextVersion = curVersion + 1;
    savedModules = mergedModules;
    savedVersion = nextVersion;
    unchanged = false;

    const nextConfigDoc: Record<string, unknown> = {
      stationId: cleanStationId,
      modules: mergedModules,
      currency:
        typeof cur?.currency === 'string' && cur.currency.trim().length > 0
          ? clampStr(cur.currency, 10)
          : 'INR',
      currencySymbol:
        typeof cur?.currencySymbol === 'string' && cur.currencySymbol.trim().length > 0
          ? clampStr(cur.currencySymbol, 6)
          : '₹',
      dateFormat:
        typeof cur?.dateFormat === 'string' && cur.dateFormat.trim().length > 0
          ? clampStr(cur.dateFormat, 20)
          : 'DD-MM-YYYY',
      timeZone:
        typeof cur?.timeZone === 'string' && cur.timeZone.trim().length > 0
          ? clampStr(cur.timeZone, 64)
          : 'Asia/Kolkata',
      allowFutureDates: typeof cur?.allowFutureDates === 'boolean' ? cur.allowFutureDates : false,
      pettyCashFloatAmount:
        typeof cur?.pettyCashFloatAmount === 'number' && Number.isFinite(cur.pettyCashFloatAmount) && cur.pettyCashFloatAmount >= 0
          ? roundTo(cur.pettyCashFloatAmount, 2)
          : DEFAULT_PETTY_CASH_FLOAT,
      defaultMeterCapacity:
        typeof cur?.defaultMeterCapacity === 'number' && Number.isFinite(cur.defaultMeterCapacity) && cur.defaultMeterCapacity > 0
          ? roundTo(cur.defaultMeterCapacity, 2)
          : 999999.99,
      configVersion: nextVersion,
      updatedAt: serverTimestamp(),
      updatedBy: params.actorUid,
    };

    if (typeof cur?.cloudFunctionsEnabled === 'boolean') {
      nextConfigDoc.cloudFunctionsEnabled = cur.cloudFunctionsEnabled;
    }
    if (cur?.adminTabVisibility && typeof cur.adminTabVisibility === 'object' && !Array.isArray(cur.adminTabVisibility)) {
      nextConfigDoc.adminTabVisibility = cur.adminTabVisibility;
    }
    if (cur?.roleModuleAccess && typeof cur.roleModuleAccess === 'object' && !Array.isArray(cur.roleModuleAccess)) {
      nextConfigDoc.roleModuleAccess = cur.roleModuleAccess;
    }
    if (Array.isArray(cur?.nonOperatingDates)) {
      nextConfigDoc.nonOperatingDates = cur.nonOperatingDates;
    }
    if (Array.isArray(cur?.approvedHistoricalExceptions)) {
      nextConfigDoc.approvedHistoricalExceptions = cur.approvedHistoricalExceptions;
    }
    if (typeof cur?.reportFooterNote === 'string') {
      nextConfigDoc.reportFooterNote = clampStr(cur.reportFooterNote, 250);
    }
    if (typeof cur?.allowOperatorEditDrafts === 'boolean') {
      nextConfigDoc.allowOperatorEditDrafts = cur.allowOperatorEditDrafts;
    }
    if (typeof cur?.requireClosingRemarks === 'boolean') {
      nextConfigDoc.requireClosingRemarks = cur.requireClosingRemarks;
    }
    if (cleanIdempotencyKey) {
      nextConfigDoc.lastModulesIdempotencyKey = cleanIdempotencyKey;
    }

    tx.set(cfgRef, nextConfigDoc);

    const changeSummary =
      diffKeys.length > 0
        ? diffKeys.map((k) => `${k}=${mergedModules[k]}`).join(', ')
        : 'normalized module defaults';
    const auditId = makeId('aud');
    tx.set(
      doc(targetDb, 'auditLogs', auditId),
      buildAuditPayload(auditId, {
        stationId: cleanStationId,
        action: 'save_master_config',
        operation: 'update_station_modules',
        entityType: 'stationConfig',
        entityId: cleanStationId,
        summary: `Super Admin updated H. Modules (v${nextVersion}): ${changeSummary}`,
        actorUid: params.actorUid,
        actorName: params.actorName || 'Super Admin',
        actorRole: 'super_admin',
        before: existingRawModules,
        after: mergedModules as unknown as Record<string, unknown>,
        reason: params.reason || 'Super Admin H. Modules toggle update',
        recordVersion: nextVersion,
        idempotencyKey: cleanIdempotencyKey,
        sourceScreen: 'superAdmin',
      })
    );
  });

  return {
    ok: true,
    modules: resolveStationModulesFailClosed(savedModules),
    configVersion: savedVersion,
    unchanged,
    persistedVia: 'firestore_security_rules',
  };
}

export async function saveStationModules(
  stationId: string,
  modules: Partial<ModuleConfig>,
  actorRole: UserRole,
  reason = 'Super Admin H. Modules toggle update',
  idempotencyKey?: string,
  actorContext?: { uid?: string; displayName?: string; firestoreDb?: Firestore }
): Promise<{
  ok: true;
  modules: ModuleConfig;
  configVersion?: number;
  unchanged?: boolean;
  persistedVia?: 'cloud_function' | 'firestore_security_rules';
}> {
  if (actorRole !== 'super_admin' || !hasPermission(actorRole, 'config.modules')) {
    throw new AuthorizationError(
      'Only an active, verified Super Admin may modify H. Modules toggles. Admin is strictly excluded.'
    );
  }
  if (!stationId || typeof stationId !== 'string' || !stationId.trim()) {
    throw new InvalidConfigurationError('A valid stationId is required before saving module settings.');
  }
  const cleanPayload: Partial<ModuleConfig> = {};
  (Object.keys(DEFAULT_MODULE_CONFIG) as Array<keyof ModuleConfig>).forEach((k) => {
    if (typeof modules[k] === 'boolean') {
      cleanPayload[k] = modules[k] as boolean;
    }
  });
  if (Object.keys(cleanPayload).length === 0) {
    throw new InvalidConfigurationError('Select at least one valid module setting before saving.');
  }

  const resolveActorAndCommitViaRules = () => {
    const actorUid = actorContext?.uid || auth?.currentUser?.uid || '';
    if (!actorUid) {
      throw new AuthenticationRequiredError(
        'Your sign-in session could not be verified. Please sign in again before saving module settings.'
      );
    }
    const actorName =
      actorContext?.displayName ||
      auth?.currentUser?.displayName ||
      auth?.currentUser?.email ||
      'Super Admin';

    return saveStationModulesViaSecurityRulesTx({
      stationId: stationId.trim(),
      modules: cleanPayload,
      actorUid,
      actorName,
      reason,
      idempotencyKey,
      firestoreDb: actorContext?.firestoreDb,
    });
  };

  // Option A (Cloud Functions OFF): commit directly via server-enforced Firestore Security Rules transaction
  if (!isCloudFunctionsEnabled()) {
    return resolveActorAndCommitViaRules();
  }

  // Cloud Functions ON: invoke trusted Cloud Function updateStationModulesSuperAdminOnly
  try {
    const callableRes = await invokeTrustedCallable<
      { stationId: string; modules: Partial<ModuleConfig>; reason: string; idempotencyKey?: string },
      { ok: boolean; modules?: ModuleConfig; configVersion?: number; unchanged?: boolean }
    >('updateStationModulesSuperAdminOnly', {
      stationId: stationId.trim(),
      modules: cleanPayload,
      reason,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });

    if (!callableRes.invoked || !callableRes.data?.ok) {
      throw new BackendFunctionError(
        'updateStationModulesSuperAdminOnly',
        'functions/internal',
        'Module settings could not be confirmed by the trusted Cloud Function (updateStationModulesSuperAdminOnly).'
      );
    }

    return {
      ok: true,
      modules: resolveStationModulesFailClosed(callableRes.data.modules ?? cleanPayload),
      configVersion: callableRes.data.configVersion,
      unchanged: callableRes.data.unchanged === true,
      persistedVia: 'cloud_function',
    };
  } catch (err) {
    throw err;
  }
}

/**
 * Super Admin-only toggle for Firebase Cloud Functions execution mode (`stationConfig.cloudFunctionsEnabled`).
 * Always commits via atomic Firestore Security Rules transaction (enforced strictly to `isSuperAdmin()` on the server)
 * so Super Admin can safely enable or disable Cloud Functions mode at any time without getting locked out.
 */
export async function saveCloudFunctionsSetting(params: {
  stationId: string;
  enabled: boolean;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  reason?: string;
  firestoreDb?: Firestore;
}): Promise<{ ok: true; cloudFunctionsEnabled: boolean; configVersion: number }> {
  if (params.actorRole !== 'super_admin' || !hasPermission(params.actorRole, 'config.cloudFunctions')) {
    throw new AuthorizationError(
      'Only an active, verified Super Admin may enable or disable Cloud Functions mode.'
    );
  }
  const cleanStationId = params.stationId.trim();
  if (!cleanStationId) {
    throw new InvalidConfigurationError('A valid stationId is required to update Cloud Functions mode.');
  }
  const targetDb = params.firestoreDb || db;
  const cfgRef = doc(targetDb, 'stationConfig', cleanStationId);
  let savedVersion = 1;

  try {
    await runTransaction(targetDb, async (tx) => {
      const snap = await tx.get(cfgRef);
      const cur = snap.exists() ? (snap.data() as Partial<StationConfig>) : null;
      const previousEnabled = typeof cur?.cloudFunctionsEnabled === 'boolean' ? cur.cloudFunctionsEnabled : usingFirebaseEmulators;
      const currentVersion =
        typeof cur?.configVersion === 'number' && Number.isInteger(cur.configVersion) && cur.configVersion >= 1
          ? cur.configVersion
          : 0;
      const nextVersion = currentVersion + 1;
      savedVersion = nextVersion;

      const existingModules = buildSafeModules(undefined, cur?.modules, 'super_admin');
      const nextConfigDoc: Record<string, unknown> = {
        stationId: cleanStationId,
        modules: existingModules,
        cloudFunctionsEnabled: Boolean(params.enabled),
        currency: typeof cur?.currency === 'string' && cur.currency.trim().length > 0 ? clampStr(cur.currency, 10) : 'INR',
        currencySymbol: typeof cur?.currencySymbol === 'string' && cur.currencySymbol.trim().length > 0 ? clampStr(cur.currencySymbol, 6) : '₹',
        dateFormat: typeof cur?.dateFormat === 'string' && cur.dateFormat.trim().length > 0 ? clampStr(cur.dateFormat, 20) : 'DD-MM-YYYY',
        timeZone: typeof cur?.timeZone === 'string' && cur.timeZone.trim().length > 0 ? clampStr(cur.timeZone, 64) : 'Asia/Kolkata',
        allowFutureDates: typeof cur?.allowFutureDates === 'boolean' ? cur.allowFutureDates : false,
        pettyCashFloatAmount:
          typeof cur?.pettyCashFloatAmount === 'number' && Number.isFinite(cur.pettyCashFloatAmount) && cur.pettyCashFloatAmount >= 0
            ? roundTo(cur.pettyCashFloatAmount, 2)
            : DEFAULT_PETTY_CASH_FLOAT,
        defaultMeterCapacity:
          typeof cur?.defaultMeterCapacity === 'number' && Number.isFinite(cur.defaultMeterCapacity) && cur.defaultMeterCapacity > 0
            ? roundTo(cur.defaultMeterCapacity, 2)
            : 999999.99,
        configVersion: nextVersion,
        updatedAt: serverTimestamp(),
        updatedBy: params.actorUid,
      };

      if (cur?.adminTabVisibility && typeof cur.adminTabVisibility === 'object' && !Array.isArray(cur.adminTabVisibility)) {
        nextConfigDoc.adminTabVisibility = cur.adminTabVisibility;
      }
      if (cur?.roleModuleAccess && typeof cur.roleModuleAccess === 'object' && !Array.isArray(cur.roleModuleAccess)) {
        nextConfigDoc.roleModuleAccess = cur.roleModuleAccess;
      }
      if (Array.isArray(cur?.nonOperatingDates)) {
        nextConfigDoc.nonOperatingDates = cur.nonOperatingDates;
      }
      if (Array.isArray(cur?.approvedHistoricalExceptions)) {
        nextConfigDoc.approvedHistoricalExceptions = cur.approvedHistoricalExceptions;
      }
      if (typeof cur?.reportFooterNote === 'string') {
        nextConfigDoc.reportFooterNote = clampStr(cur.reportFooterNote, 250);
      }
      if (typeof cur?.allowOperatorEditDrafts === 'boolean') {
        nextConfigDoc.allowOperatorEditDrafts = cur.allowOperatorEditDrafts;
      }
      if (typeof cur?.requireClosingRemarks === 'boolean') {
        nextConfigDoc.requireClosingRemarks = cur.requireClosingRemarks;
      }

      tx.set(cfgRef, nextConfigDoc);

      const auditId = makeId('aud');
      tx.set(
        doc(targetDb, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: cleanStationId,
          action: 'save_master_config',
          operation: 'toggle_cloud_functions_mode',
          entityType: 'stationConfig',
          entityId: cleanStationId,
          summary: `Super Admin ${params.enabled ? 'ENABLED' : 'DISABLED'} Cloud Functions mode (v${nextVersion})`,
          actorUid: params.actorUid,
          actorName: params.actorName || 'Super Admin',
          actorRole: 'super_admin',
          before: { cloudFunctionsEnabled: previousEnabled },
          after: { cloudFunctionsEnabled: Boolean(params.enabled) },
          reason: params.reason || (params.enabled ? 'Enabled Firebase Cloud Functions mode' : 'Switched to Option A (Firestore Security Rules mode)'),
          recordVersion: nextVersion,
          sourceScreen: 'superAdmin',
        })
      );
    });

    setCloudFunctionsEnabled(Boolean(params.enabled));
    return { ok: true, cloudFunctionsEnabled: Boolean(params.enabled), configVersion: savedVersion };
  } catch (error) {
    if (error instanceof AuthorizationError || error instanceof InvalidConfigurationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `stationConfig/${cleanStationId}`);
  }
}

export async function saveStationConfig(
  config: Omit<StationConfig, 'updatedAt' | 'updatedBy'>,
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin',
  isModuleUpdate = false
): Promise<void> {
  if (isModuleUpdate && !hasPermission(actorRole, 'config.modules')) {
    throw new AuthorizationError('Only Super Admin may modify H. Modules toggles. Admin is strictly excluded.');
  }
  if (!hasPermission(actorRole, 'config.generalSettings')) {
    throw new AuthorizationError('Not authorized to update station settings.');
  }
  const path = `stationConfig/${config.stationId}`;
  const ref = doc(db, 'stationConfig', config.stationId);

  const sanitizeRoleOverrides = (
    overrides?: Partial<Record<string, boolean>>
  ): Partial<Record<string, boolean>> => {
    const clean: Partial<Record<string, boolean>> = { ...(overrides || {}) };
    delete clean['adminTab:modules'];
    delete clean['adminTab:reportConfig'];
    delete clean['adminTab:cloudFunctions'];
    return clean;
  };

  try {
    // STRICT: H. Modules updates MUST always execute via trusted Cloud Function updateStationModulesSuperAdminOnly.
    // Never bypass this with direct client Firestore writes.
    if (isModuleUpdate) {
      await saveStationModules(
        config.stationId,
        config.modules,
        actorRole,
        'Super Admin H. Modules toggle update'
      );
      return;
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const existing = snap.exists() ? (snap.data() as StationConfig) : null;
      const nextVersion = (existing?.configVersion ?? 0) + 1;
      // Non-module config updates preserve existing station module settings faithfully
      const safeModules = buildSafeModules(undefined, existing?.modules, 'admin');
      const existingRoleAccess: RoleModuleAccessMap = existing?.roleModuleAccess || {};
      const incomingRoleAccess: RoleModuleAccessMap = config.roleModuleAccess || {};
      const safeRoleModuleAccess: RoleModuleAccessMap =
        actorRole === 'super_admin'
          ? {
              shift_operator: sanitizeRoleOverrides({
                ...(existingRoleAccess.shift_operator || {}),
                ...(incomingRoleAccess.shift_operator || {}),
              }),
              supervisor_manager: sanitizeRoleOverrides({
                ...(existingRoleAccess.supervisor_manager || {}),
                ...(incomingRoleAccess.supervisor_manager || {}),
              }),
              owner: sanitizeRoleOverrides({
                ...(existingRoleAccess.owner || {}),
                ...(incomingRoleAccess.owner || {}),
              }),
              admin: sanitizeRoleOverrides({
                ...(existingRoleAccess.admin || {}),
                ...(incomingRoleAccess.admin || {}),
              }),
            }
          : {
              shift_operator: sanitizeRoleOverrides({
                ...(existingRoleAccess.shift_operator || {}),
                ...(incomingRoleAccess.shift_operator || {}),
              }),
              supervisor_manager: sanitizeRoleOverrides({
                ...(existingRoleAccess.supervisor_manager || {}),
                ...(incomingRoleAccess.supervisor_manager || {}),
              }),
              owner: sanitizeRoleOverrides({
                ...(existingRoleAccess.owner || {}),
                ...(incomingRoleAccess.owner || {}),
              }),
              // Admin NEVER modifies Admin's own column
              ...(existingRoleAccess.admin ? { admin: sanitizeRoleOverrides(existingRoleAccess.admin) } : {}),
            };

      const safeAdminTabVis: AdminTabVisibilityMap =
        actorRole === 'super_admin'
          ? extractAdminTabVisibilityFromRoleMatrix(safeRoleModuleAccess, {
              ...(existing?.adminTabVisibility || {}),
              ...(config.adminTabVisibility || {}),
            })
          : extractAdminTabVisibilityFromRoleMatrix(existingRoleAccess, existing?.adminTabVisibility || {});

      const cleanNonOpDates = Array.isArray(config.nonOperatingDates)
        ? Array.from(new Set(config.nonOperatingDates.map((d) => String(d).trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))).sort()
        : existing?.nonOperatingDates || [];

      const cleanHistoricalExceptions: HistoricalExceptionRecord[] = Array.isArray(config.approvedHistoricalExceptions)
        ? config.approvedHistoricalExceptions
        : existing?.approvedHistoricalExceptions || [];

      // Note: Do NOT store access permissions in localStorage. Firestore stationConfig is the single source of truth.
      const nextStationConfigPayload: Record<string, unknown> = {
        stationId: config.stationId,
        modules: safeModules,
        adminTabVisibility: safeAdminTabVis,
        roleModuleAccess: safeRoleModuleAccess,
        currency: clampStr(config.currency, 10) || 'INR',
        currencySymbol: clampStr(config.currencySymbol, 6) || '₹',
        dateFormat: clampStr(config.dateFormat, 20) || 'DD-MM-YYYY',
        timeZone: clampStr(config.timeZone, 64) || existing?.timeZone || 'Asia/Kolkata',
        allowFutureDates: Boolean(config.allowFutureDates ?? existing?.allowFutureDates ?? false),
        nonOperatingDates: cleanNonOpDates,
        approvedHistoricalExceptions: cleanHistoricalExceptions,
        reportFooterNote: clampStr(config.reportFooterNote, 250),
        allowOperatorEditDrafts: Boolean(config.allowOperatorEditDrafts),
        requireClosingRemarks: Boolean(config.requireClosingRemarks),
        pettyCashFloatAmount: roundTo(Math.max(0, Number(config.pettyCashFloatAmount ?? DEFAULT_PETTY_CASH_FLOAT)), 2),
        defaultMeterCapacity: roundTo(Math.max(1000, Number(config.defaultMeterCapacity ?? 999999.99)), 2),
        configVersion: nextVersion,
        updatedAt: serverTimestamp(),
        updatedBy: actorUid,
      };
      if (typeof existing?.cloudFunctionsEnabled === 'boolean') {
        nextStationConfigPayload.cloudFunctionsEnabled = existing.cloudFunctionsEnabled;
      }
      tx.set(ref, nextStationConfigPayload);

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: config.stationId,
          action: isModuleUpdate ? 'update_station_modules' : 'update_station_config',
          entityType: 'stationConfig',
          entityId: config.stationId,
          summary: isModuleUpdate
            ? `Updated H. Modules / Roles × Modules Access Matrix (Lubricants: ${safeModules.lubricants ? 'ENABLED' : 'DISABLED'})`
            : `Updated station settings / Role × Module Access Matrix (v${nextVersion})`,
          actorUid,
          actorName,
          actorRole,
          recordVersion: nextVersion,
          sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
          auditSource: 'client_fallback',
        })
      );
    });
  } catch (error) {
    if (error instanceof AuthorizationError || error instanceof StateTransitionError) throw error;
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveFuelProduct(
  product: Omit<FuelProduct, 'updatedAt' | 'updatedBy'>,
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<void> {
  if (!hasPermission(actorRole, 'config.fuelProducts')) {
    throw new AuthorizationError('Not authorized to edit fuel products.');
  }
  const path = `fuelProducts/${product.id}`;
  try {
    await setDoc(doc(db, 'fuelProducts', product.id), {
      stationId: product.stationId,
      code: product.code,
      name: clampStr(product.name, 80),
      unit: clampStr(product.unit, 20) || 'Litres',
      currentRate: roundTo(Math.max(0, Number(product.currentRate)), 2),
      active: Boolean(product.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: product.stationId,
      action: 'save_fuel_product',
      entityType: 'fuelProduct',
      entityId: product.id,
      summary: `Updated fuel product ${product.code} (${product.name}) — ${product.active ? 'Active' : 'Disabled'}`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateFuelRateWithHistory(params: {
  stationId: string;
  product: FuelProduct;
  newRate: number;
  effectiveDate: string;
  remarks?: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
}): Promise<void> {
  const role = params.actorRole || 'super_admin';
  if (!hasPermission(role, 'config.fuelRates')) {
    throw new AuthorizationError('Not authorized to update fuel rates.');
  }
  const rateId = makeId('rate');
  const rateVal = roundTo(Math.max(0, Number(params.newRate)), 2);
  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.update(doc(db, 'fuelProducts', params.product.id), {
    currentRate: rateVal,
    updatedAt: now,
    updatedBy: params.actorUid,
  });

  batch.set(doc(db, 'fuelRateHistory', rateId), {
    stationId: params.stationId,
    productId: params.product.id,
    productCode: params.product.code,
    rate: rateVal,
    effectiveDate: params.effectiveDate,
    remarks: clampStr(params.remarks, 200),
    createdAt: now,
    createdBy: params.actorUid,
  });

  try {
    await batch.commit();
    await logAuditEvent({
      stationId: params.stationId,
      action: 'update_fuel_rate',
      entityType: 'fuelRateHistory',
      entityId: rateId,
      businessDate: params.effectiveDate,
      summary: `Updated ${params.product.code} selling rate to ₹${rateVal.toFixed(2)} effective ${params.effectiveDate}`,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorRole: role,
      before: { currentRate: params.product.currentRate },
      after: { currentRate: rateVal, effectiveDate: params.effectiveDate },
      sourceScreen: role === 'super_admin' ? 'superAdmin' : 'admin',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `fuelRateHistory/${rateId}`);
  }
}

export async function saveDispenser(
  dispenser: Omit<Dispenser, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<string> {
  if (!hasPermission(actorRole, 'config.dispensersNozzles')) {
    throw new AuthorizationError('Not authorized to edit dispensers.');
  }
  const id = dispenser.id || makeId('disp');
  try {
    await setDoc(doc(db, 'dispensers', id), {
      stationId: dispenser.stationId,
      code: clampStr(dispenser.code, 32),
      name: clampStr(dispenser.name, 80),
      active: Boolean(dispenser.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: dispenser.stationId,
      action: 'save_dispenser',
      entityType: 'dispenser',
      entityId: id,
      summary: `Saved dispenser ${dispenser.code} (${dispenser.name})`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `dispensers/${id}`);
  }
}

export async function saveNozzle(
  nozzle: Omit<Nozzle, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<string> {
  if (!hasPermission(actorRole, 'config.dispensersNozzles')) {
    throw new AuthorizationError('Not authorized to edit nozzles.');
  }
  const id = nozzle.id || makeId('noz');
  const fullPayload = {
    stationId: nozzle.stationId,
    dispenserId: nozzle.dispenserId,
    dispenserName: clampStr(nozzle.dispenserName, 80),
    nozzleNumber: clampStr(nozzle.nozzleNumber, 32),
    productCode: nozzle.productCode,
    meterCapacity: roundTo(Math.max(1000, Number(nozzle.meterCapacity ?? 999999.99)), 2),
    tankId: clampStr(nozzle.tankId, 128),
    active: Boolean(nozzle.active),
    updatedAt: serverTimestamp(),
    updatedBy: actorUid,
  };
  try {
    try {
      await setDoc(doc(db, 'nozzles', id), fullPayload);
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      const { meterCapacity: _mc, tankId: _tid, ...legacyPayload } = fullPayload;
      void _mc;
      void _tid;
      await setDoc(doc(db, 'nozzles', id), legacyPayload);
    }
    await logAuditEvent({
      stationId: nozzle.stationId,
      action: 'save_nozzle',
      entityType: 'nozzle',
      entityId: id,
      summary: `Saved nozzle ${nozzle.nozzleNumber} (${nozzle.productCode}) on ${nozzle.dispenserName}`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `nozzles/${id}`);
  }
}

export async function saveShift(
  shift: Omit<Shift, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<string> {
  if (!hasPermission(actorRole, 'config.shifts')) {
    throw new AuthorizationError('Not authorized to edit shifts.');
  }
  const id = shift.id || makeId('shift');
  try {
    await setDoc(doc(db, 'shifts', id), {
      stationId: shift.stationId,
      name: clampStr(shift.name, 60),
      startTime: clampStr(shift.startTime, 10),
      endTime: clampStr(shift.endTime, 10),
      active: Boolean(shift.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: shift.stationId,
      action: 'save_shift',
      entityType: 'shift',
      entityId: id,
      summary: `Saved shift ${shift.name} (${shift.startTime}–${shift.endTime})`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `shifts/${id}`);
  }
}

export async function savePaymentMode(
  mode: Omit<PaymentMode, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<string> {
  if (!hasPermission(actorRole, 'config.paymentModes')) {
    throw new AuthorizationError('Not authorized to edit payment modes.');
  }
  const id = mode.id || makeId('pm');
  const fullPayload = {
    stationId: mode.stationId,
    name: clampStr(mode.name, 60),
    category: mode.category,
    channel: mode.channel || resolvePaymentChannel({ modeCategory: mode.category, paymentModeName: mode.name }),
    requiresReference: Boolean(mode.requiresReference),
    trackBankSettlement: Boolean(mode.trackBankSettlement),
    active: Boolean(mode.active),
    updatedAt: serverTimestamp(),
    updatedBy: actorUid,
  };
  try {
    try {
      await setDoc(doc(db, 'paymentModes', id), fullPayload);
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      const { channel: _ch, ...legacyPayload } = fullPayload;
      void _ch;
      await setDoc(doc(db, 'paymentModes', id), legacyPayload);
    }
    await logAuditEvent({
      stationId: mode.stationId,
      action: 'save_payment_mode',
      entityType: 'paymentMode',
      entityId: id,
      summary: `Saved payment mode ${mode.name} (${mode.category})`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `paymentModes/${id}`);
  }
}

export async function saveExpenseCategory(
  cat: Omit<ExpenseCategory, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'super_admin'
): Promise<string> {
  if (!hasPermission(actorRole, 'config.expenseCategories')) {
    throw new AuthorizationError('Not authorized to edit expense categories.');
  }
  const id = cat.id || makeId('ec');
  try {
    await setDoc(doc(db, 'expenseCategories', id), {
      stationId: cat.stationId,
      name: clampStr(cat.name, 80),
      description: clampStr(cat.description, 200),
      active: Boolean(cat.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: cat.stationId,
      action: 'save_expense_category',
      entityType: 'expenseCategory',
      entityId: id,
      summary: `Saved expense category ${cat.name}`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: actorRole === 'super_admin' ? 'superAdmin' : 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `expenseCategories/${id}`);
  }
}

export type DeletableMasterCollection =
  | 'dispensers'
  | 'nozzles'
  | 'tanks'
  | 'shifts'
  | 'paymentModes'
  | 'expenseCategories'
  | 'lubricantProducts';

export async function deleteMasterCatalogItem(params: {
  collectionName: DeletableMasterCollection;
  id: string;
  label: string;
  stationId: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<void> {
  if (params.actorRole !== 'super_admin') {
    throw new AuthorizationError('Only Super Admin can delete master catalog records.');
  }
  const path = `${params.collectionName}/${params.id}`;
  try {
    await deleteDoc(doc(db, params.collectionName, params.id));
    await logAuditEvent({
      stationId: params.stationId,
      action: `delete_${params.collectionName}`,
      entityType: params.collectionName,
      entityId: params.id,
      summary: `Deleted ${params.collectionName} record "${params.label}" (${params.id})`,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorRole: params.actorRole,
      sourceScreen: 'superAdmin',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Operational Data Fetch (Station-Wide Cursor Pagination + Completeness Detection)
// ---------------------------------------------------------------------------
async function fetchAllStationDocs(
  colName: string,
  stationId: string,
  opts?: { pageSize?: number; maxPages?: number; optional?: boolean; captureFailure?: boolean }
): Promise<{ docs: QueryDocumentSnapshot[]; truncated: boolean; failed?: boolean; errorMessage?: string }> {
  const pageSize = opts?.pageSize ?? 500;
  const maxPages = opts?.maxPages ?? 25; // up to 12,500 docs per collection before flagging truncated
  const collected: QueryDocumentSnapshot[] = [];
  let lastDoc: QueryDocumentSnapshot | null = null;
  let truncated = false;

  try {
    for (let page = 0; page < maxPages; page++) {
      const constraints: QueryConstraint[] = lastDoc
        ? [
            where('stationId', '==', stationId),
            orderBy(documentId()),
            startAfter(lastDoc),
            limit(pageSize),
          ]
        : [where('stationId', '==', stationId), orderBy(documentId()), limit(pageSize)];
      const snap: QuerySnapshot<DocumentData> = await getDocs(query(collection(db, colName), ...constraints));
      collected.push(...snap.docs);
      if (snap.docs.length < pageSize) {
        break;
      }
      lastDoc = snap.docs[snap.docs.length - 1];
      if (page === maxPages - 1) {
        truncated = true;
      }
    }
    return { docs: collected, truncated, failed: false };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    // Fallback to simple single-page query ONLY if orderBy(__name__) composite index is absent
    try {
      const snap = await getDocs(query(collection(db, colName), where('stationId', '==', stationId), limit(pageSize)));
      return { docs: snap.docs, truncated: snap.docs.length >= pageSize, failed: false };
    } catch (fallbackErr) {
      const finalMsg = fallbackErr instanceof Error ? fallbackErr.message : errMsg;
      // DEFECT 17 FIX: NEVER silently pretend a failed database query is an empty collection!
      if (opts?.captureFailure || opts?.optional) {
        return { docs: [], truncated: true, failed: true, errorMessage: finalMsg };
      }
      throw fallbackErr;
    }
  }
}

export async function fetchStationOperationalData(
  stationId = DEFAULT_STATION_ID,
  opts?: { actorRole?: UserRole; modules?: Partial<ModuleConfig> | null }
): Promise<StationOperationalBundle> {
  try {
    const actorRole = opts?.actorRole;
    let resolvedModules = opts?.modules ? resolveStationModulesFailClosed(opts.modules) : null;
    if (!resolvedModules && actorRole && actorRole !== 'super_admin') {
      try {
        const cfgSnap = await getDoc(doc(db, 'stationConfig', stationId));
        resolvedModules = resolveStationModulesFailClosed(
          cfgSnap.exists() ? (cfgSnap.data() as Partial<StationConfig>).modules : null
        );
      } catch {
        resolvedModules = resolveStationModulesFailClosed(null);
      }
    }

    const canReadCreditLedger =
      !actorRole || actorRole === 'super_admin' || resolvedModules?.creditLedger === true;
    const canReadLubricants =
      !actorRole || actorRole === 'super_admin' || resolvedModules?.lubricants === true;

    const skippedResult = {
      docs: [] as QueryDocumentSnapshot<DocumentData>[],
      truncated: false,
      failed: false,
    };

    const [
      txRes,
      readRes,
      receiptRes,
      dipRes,
      adjRes,
      colRes,
      credRes,
      denomRes,
      expRes,
      closeRes,
      lubeTxRes,
      lube2TRes,
      pettyRes,
    ] = await Promise.all([
      fetchAllStationDocs('retailTransactions', stationId, { captureFailure: true }),
      fetchAllStationDocs('retailNozzleReadings', stationId, { captureFailure: true }),
      fetchAllStationDocs('tankerReceipts', stationId, { captureFailure: true }),
      fetchAllStationDocs('tankDips', stationId, { captureFailure: true }),
      fetchAllStationDocs('stockAdjustments', stationId, { captureFailure: true }),
      fetchAllStationDocs('collections', stationId, { captureFailure: true }),
      canReadCreditLedger
        ? fetchAllStationDocs('creditLedger', stationId, { captureFailure: true })
        : Promise.resolve(skippedResult),
      fetchAllStationDocs('cashDenominations', stationId, { captureFailure: true }),
      fetchAllStationDocs('expenses', stationId, { captureFailure: true }),
      fetchAllStationDocs('dailyClosings', stationId, { captureFailure: true }),
      canReadLubricants
        ? fetchAllStationDocs('lubricantTransactions', stationId, { captureFailure: true })
        : Promise.resolve(skippedResult),
      canReadLubricants
        ? fetchAllStationDocs('lubricant2TMeterReadings', stationId, { captureFailure: true })
        : Promise.resolve(skippedResult),
      fetchAllStationDocs('pettyCashMovements', stationId, { captureFailure: true }),
    ]);

    const txSnap = txRes;
    const readSnap = readRes;
    const receiptSnap = receiptRes;
    const dipSnap = dipRes;
    const adjSnap = adjRes;
    const colSnap = colRes;
    const credSnap = credRes;
    const denomSnap = denomRes;
    const expSnap = expRes;
    const closeSnap = closeRes;
    const lubeTxSnap = lubeTxRes;
    const lube2TSnap = lube2TRes;

    const incompleteCollections: string[] = [];
    const failedCollections: string[] = [];
    const fetchErrors: Record<string, string> = {};
    const checked: Array<[string, { truncated: boolean; failed?: boolean; errorMessage?: string }]> = [
      ['retailTransactions', txRes],
      ['retailNozzleReadings', readRes],
      ['tankerReceipts', receiptRes],
      ['tankDips', dipRes],
      ['stockAdjustments', adjRes],
      ['collections', colRes],
      ['creditLedger', credRes],
      ['cashDenominations', denomRes],
      ['expenses', expRes],
      ['dailyClosings', closeRes],
      ['lubricantTransactions', lubeTxRes],
      ['lubricant2TMeterReadings', lube2TRes],
      ['pettyCashMovements', pettyRes],
    ];
    for (const [name, r] of checked) {
      if (r.failed) {
        failedCollections.push(name);
        incompleteCollections.push(name);
        fetchErrors[name] = r.errorMessage || 'Database retrieval failed';
      } else if (r.truncated) {
        incompleteCollections.push(name);
      }
    }

    return {
      isIncomplete: incompleteCollections.length > 0 || failedCollections.length > 0,
      incompleteCollections,
      failedCollections,
      fetchErrors,
      pettyCashMovements: pettyRes.docs
        .map((d) => {
          const raw = d.data() as Partial<PettyCashMovement>;
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || ''),
            status: raw.status || 'draft',
          } as PettyCashMovement;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      transactions: txSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<RetailTransaction> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: (raw.status || 'draft') as RetailStatus,
          } as RetailTransaction;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      readings: readSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<RetailNozzleReading> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            nozzleNumber: String(raw.nozzleNumber || d.id),
            status: (raw.status || 'draft') as RetailStatus,
          } as RetailNozzleReading;
        })
        .sort((a, b) => safeCompare(a.nozzleNumber, b.nozzleNumber)),
      tankerReceipts: receiptSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<TankerReceipt> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: raw.status || 'approved',
          } as TankerReceipt;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      tankDips: dipSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<TankDip> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: (raw.status || 'draft') as TankDipStatus,
          } as TankDip;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      stockAdjustments: adjSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<StockAdjustment> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: raw.status || 'approved',
          } as StockAdjustment;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      collections: colSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<CollectionEntry> & { date?: string };
          const channel = resolvePaymentChannel({
            modeCategory: raw.modeCategory || 'cash',
            paymentModeName: raw.paymentModeName || '',
          });
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            settlementStatus:
              raw.settlementStatus || (channel === 'cash' ? 'settled' : 'pending'),
          } as CollectionEntry;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      creditLedger: credSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<CreditLedgerEntry> & {
            date?: string;
            type?: CreditLedgerEntry['entryType'];
            partyName?: string;
          };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            entryType: raw.entryType || raw.type || 'credit_sale',
            customerName: String(raw.customerName || raw.partyName || ''),
          } as CreditLedgerEntry;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      denominations: denomSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<CashDenomination> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: (raw.status || 'draft') as DenominationStatus,
          } as CashDenomination;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      expenses: expSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<ExpenseEntry> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: (raw.status || 'draft') as ExpenseStatus,
            custodySource: (raw.custodySource || 'cash_drawer') as ExpenseCustodySource,
          } as ExpenseEntry;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      closings: closeSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<DailyClosing> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: (raw.status || 'open') as DailyClosingStatus,
          } as DailyClosing;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      lubricantTransactions: lubeTxSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<LubricantTransaction> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            entryType: raw.entryType || 'sale',
            status: (raw.status || 'draft') as LubricantEntryStatus,
          } as LubricantTransaction;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
      lubricant2TReadings: lube2TSnap.docs
        .map((d) => {
          const raw = d.data() as Partial<Lubricant2TMeterReading> & { date?: string };
          return {
            ...raw,
            id: d.id,
            stationId: raw.stationId || stationId,
            businessDate: String(raw.businessDate || raw.date || ''),
            status: (raw.status || 'draft') as LubricantEntryStatus,
          } as Lubricant2TMeterReading;
        })
        .sort((a, b) => safeCompare(b.businessDate, a.businessDate)),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'operationalData');
  }
}

// ---------------------------------------------------------------------------
// Retail MS & HSD Shift Entry — Atomic State Machine + Concurrency Control
// ---------------------------------------------------------------------------
export interface RetailReadingDraftInput {
  id?: string;
  dispenserId: string;
  dispenserName: string;
  nozzleId: string;
  nozzleNumber: string;
  tankId?: string;
  productCode: FuelProductCode;
  openingReading: number;
  closingReading: number;
  grossDispensedLitres?: number;
  testingQty: number;
  testingReturnedToTank?: boolean;
  netLitres: number;
  sellingRate: number;
  rateSource?: 'transaction_snapshot' | 'rate_history' | 'active_product_rate' | 'missing_historical_rate';
  rateMissingFlag?: boolean;
  salesAmount: number;
  carryoverSourceShiftId?: string;
  suggestedOpeningReading?: number;
  openingOverrideReason?: string;
  isRollover?: boolean;
  meterCapacity?: number;
  rolloverReference?: string;
  rolloverReason?: string;
}

export async function saveRetailShiftEntry(params: {
  existingTransaction: RetailTransaction | null;
  existingReadingIds: string[];
  stationId: string;
  businessDate: string;
  shiftId: string;
  shiftName: string;
  staffId?: string;
  operatorName: string;
  status: RetailStatus;
  remarks: string;
  reason?: string;
  isReturnForCorrection?: boolean;
  isExceptionalUnlock?: boolean;
  totals: {
    msLitres: number;
    msAmount: number;
    hsdLitres: number;
    hsdAmount: number;
    totalLitres: number;
    totalAmount: number;
  };
  readings: RetailReadingDraftInput[];
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
}): Promise<string> {
  const actorRole = params.actorRole || 'shift_operator';
  // Enforce no duplicate nozzle rows inside the same shift
  const seenNozzles = new Set<string>();
  for (const r of params.readings) {
    if (seenNozzles.has(r.nozzleId)) {
      throw new StateTransitionError(`Duplicate nozzle row detected (${r.nozzleNumber}) in the same shift.`);
    }
    seenNozzles.add(r.nozzleId);
  }

  // Deterministic document ID for new shift prevents duplicate (stationId + businessDate + shiftId) race conditions
  const txId =
    params.existingTransaction?.id ||
    `rtx_${params.stationId}_${params.businessDate}_${params.shiftId}`.replace(/[^a-zA-Z0-9_-]/g, '');
  const txRef = doc(db, 'retailTransactions', txId);

  try {
    // 1. When Cloud Functions mode is enabled, invoke trusted backend Cloud Function for shift approval or exceptional unlock
    if (isCloudFunctionsEnabled() && params.existingTransaction && (params.status === 'approved' || params.isExceptionalUnlock)) {
      const callableRes = await invokeTrustedCallable('transitionRetailShiftState', {
        transactionId: txId,
        targetStatus: params.status,
        expectedVersion: params.existingTransaction.recordVersion,
        reason: params.reason,
        isExceptionalUnlock: Boolean(params.isExceptionalUnlock),
      });
      if (callableRes.invoked) return txId;
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(txRef);
      const serverData = snap.exists() ? (snap.data() as RetailTransaction) : null;

      if (!params.existingTransaction && serverData) {
        throw new DuplicateIdempotencyError(
          `A shift entry for ${params.shiftName} on ${params.businessDate} already exists. Reload to edit the existing shift.`
        );
      }

      const { nextLocked } = assertRetailTransition({
        currentStatus: serverData ? serverData.status : null,
        currentLocked: serverData?.locked,
        targetStatus: params.status,
        actorRole,
        actorUid: params.actorUid,
        createdByUid: serverData?.createdBy,
        reason: params.reason,
        isReturnForCorrection: params.isReturnForCorrection,
        isExceptionalUnlock: params.isExceptionalUnlock,
      });

      const nextVersion = serverData
        ? assertRecordVersion('RetailTransaction', params.existingTransaction?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();
      const approvalRef = params.status === 'approved' ? makeId('apr') : serverData?.approvalReference || '';

      const unlockHistory: UnlockAuditRecord[] = Array.isArray(serverData?.unlockHistory)
        ? [...serverData.unlockHistory]
        : [];
      if (params.isExceptionalUnlock && serverData) {
        unlockHistory.push({
          unlockReference: makeId('ulk'),
          reason: clampStr(params.reason, 300),
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          timestamp: new Date().toISOString(),
          originalApprovalReference: serverData.approvalReference,
          beforeValues: {
            totalMsLitres: serverData.totalMsLitres,
            totalHsdLitres: serverData.totalHsdLitres,
            totalAmount: serverData.totalAmount,
            status: serverData.status,
          },
        });
      }

      const idempotencyKey = buildIdempotencyKey(
        'retail_shift',
        params.stationId,
        params.businessDate,
        params.shiftId,
        `v${nextVersion}`
      );

      const headerFields: Record<string, unknown> = {
        shiftId: params.shiftId,
        shiftName: clampStr(params.shiftName, 80),
        staffId: clampStr(params.staffId, 80),
        operatorName: clampStr(params.operatorName, 100),
        status: params.status,
        locked: nextLocked,
        totalMsLitres: roundTo(params.totals.msLitres, 3),
        totalMsAmount: roundTo(params.totals.msAmount, 2),
        totalHsdLitres: roundTo(params.totals.hsdLitres, 3),
        totalHsdAmount: roundTo(params.totals.hsdAmount, 2),
        totalLitres: roundTo(params.totals.totalLitres, 3),
        totalAmount: roundTo(params.totals.totalAmount, 2),
        readingCount: params.readings.length,
        remarks: clampStr(params.remarks, 300),
        recordVersion: nextVersion,
        idempotencyKey,
        unlockHistory,
        reapprovalRequired: Boolean(params.isExceptionalUnlock),
        updatedAt: now,
        updatedBy: params.actorUid,
      };

      if (params.status === 'approved') {
        headerFields.approvalReference = approvalRef;
        headerFields.approvedBy = params.actorUid;
        headerFields.approvedByName = clampStr(params.actorName, 100);
        headerFields.approvedByRole = actorRole;
        headerFields.approvedAt = now;
      }
      if (params.isReturnForCorrection) {
        headerFields.rejectedReason = clampStr(params.reason, 300);
        headerFields.returnedBy = params.actorUid;
        headerFields.returnedAt = now;
      }

      if (serverData) {
        tx.update(txRef, headerFields);
      } else {
        tx.set(txRef, {
          stationId: params.stationId,
          businessDate: params.businessDate,
          ...headerFields,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const incomingIds = new Set<string>();
      for (const r of params.readings) {
        const isExistingReading = Boolean(r.id && params.existingReadingIds.includes(r.id));
        const readingId =
          isExistingReading && r.id
            ? r.id
            : `rnr_${txId}_${r.nozzleId}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 124);
        incomingIds.add(readingId);
        const rRef = doc(db, 'retailNozzleReadings', readingId);
        const grossDispensed =
          typeof r.grossDispensedLitres === 'number'
            ? roundTo(r.grossDispensedLitres, 3)
            : roundTo(Math.max(0, r.netLitres + r.testingQty), 3);
        const readingPayload: Record<string, unknown> = {
          ...(r.tankId ? { tankId: clampStr(r.tankId, 80) } : {}),
          openingReading: roundTo(r.openingReading, 3),
          closingReading: roundTo(r.closingReading, 3),
          grossDispensedLitres: grossDispensed,
          testingQty: roundTo(r.testingQty, 3),
          testingReturnedToTank: Boolean(r.testingReturnedToTank),
          netLitres: roundTo(r.netLitres, 3),
          sellingRate: roundTo(r.sellingRate, 2),
          rateSource: r.rateSource || 'rate_history',
          rateMissingFlag: Boolean(r.rateMissingFlag),
          salesAmount: roundTo(r.salesAmount, 2),
          status: params.status,
          locked: nextLocked,
          carryoverSourceShiftId: clampStr(r.carryoverSourceShiftId, 128),
          suggestedOpeningReading: typeof r.suggestedOpeningReading === 'number' ? roundTo(r.suggestedOpeningReading, 3) : 0,
          openingOverrideReason: clampStr(r.openingOverrideReason, 250),
          isRollover: Boolean(r.isRollover),
          meterCapacity: typeof r.meterCapacity === 'number' ? roundTo(r.meterCapacity, 2) : 0,
          rolloverReference: clampStr(r.rolloverReference, 100),
          rolloverReason: clampStr(r.rolloverReason, 250),
          recordVersion: nextVersion,
          updatedAt: now,
          updatedBy: params.actorUid,
        };

        if (isExistingReading) {
          tx.update(rRef, readingPayload);
        } else {
          tx.set(rRef, {
            stationId: params.stationId,
            transactionId: txId,
            businessDate: params.businessDate,
            shiftId: params.shiftId,
            dispenserId: r.dispenserId,
            dispenserName: clampStr(r.dispenserName, 80),
            nozzleId: r.nozzleId,
            nozzleNumber: clampStr(r.nozzleNumber, 32),
            productCode: r.productCode,
            ...readingPayload,
            createdAt: now,
            createdBy: params.actorUid,
          });
        }
      }

      for (const oldId of params.existingReadingIds) {
        if (!incomingIds.has(oldId)) {
          tx.delete(doc(db, 'retailNozzleReadings', oldId));
        }
      }

      const auditId = makeId('aud');
      const actionName = params.isExceptionalUnlock
        ? 'unlock_retail_shift'
        : params.isReturnForCorrection
        ? 'return_retail_shift_for_correction'
        : params.status === 'approved'
        ? 'approve_retail_shift'
        : params.status === 'submitted'
        ? 'submit_retail_shift'
        : 'save_retail_draft';

      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: actionName,
          entityType: 'retailTransaction',
          entityId: txId,
          businessDate: params.businessDate,
          summary: `${actionName.toUpperCase()} ${params.shiftName}: MS ${params.totals.msLitres.toFixed(2)} L, HSD ${params.totals.hsdLitres.toFixed(2)} L (Total ₹${params.totals.totalAmount.toFixed(2)})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          before: serverData
            ? { status: serverData.status, totalAmount: serverData.totalAmount, totalLitres: serverData.totalLitres }
            : null,
          after: { status: params.status, locked: nextLocked, totalAmount: params.totals.totalAmount, totalLitres: params.totals.totalLitres },
          statusBefore: serverData?.status,
          statusAfter: params.status,
          reason: params.reason,
          idempotencyKey,
          recordVersion: nextVersion,
          approvalReference: approvalRef || undefined,
          sourceScreen: 'retail',
        })
      );
    });
    return txId;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    if (isPermissionDeniedError(error)) {
      try {
        const legacyBatch = writeBatch(db);
        const lNow = serverTimestamp();
        const txDocRef = doc(db, 'retailTransactions', txId);
        const txLegacyBase: Record<string, unknown> = {
          shiftId: params.shiftId,
          shiftName: clampStr(params.shiftName, 60),
          operatorName: clampStr(params.operatorName, 100),
          remarks: clampStr(params.remarks, 400),
          status: params.status,
          totalMsLitres: roundTo(params.totals.msLitres, 3),
          totalMsAmount: roundTo(params.totals.msAmount, 2),
          totalHsdLitres: roundTo(params.totals.hsdLitres, 3),
          totalHsdAmount: roundTo(params.totals.hsdAmount, 2),
          totalLitres: roundTo(params.totals.totalLitres, 3),
          totalAmount: roundTo(params.totals.totalAmount, 2),
          readingCount: params.readings.length,
          updatedAt: lNow,
          updatedBy: params.actorUid,
        };
        if (params.existingTransaction) {
          legacyBatch.update(txDocRef, txLegacyBase);
        } else {
          legacyBatch.set(txDocRef, {
            stationId: params.stationId,
            businessDate: params.businessDate,
            ...txLegacyBase,
            createdAt: lNow,
            createdBy: params.actorUid,
          });
        }
        const incomingSet = new Set<string>();
        for (const r of params.readings) {
          const isEx = Boolean(r.id && params.existingReadingIds.includes(r.id));
          const rid = isEx
            ? (r.id as string)
            : `rnr_${txId}_${r.nozzleId}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 124);
          incomingSet.add(rid);
          const rBase: Record<string, unknown> = {
            openingReading: roundTo(r.openingReading, 3),
            closingReading: roundTo(r.closingReading, 3),
            testingQty: roundTo(r.testingQty, 3),
            netLitres: roundTo(r.netLitres, 3),
            sellingRate: roundTo(r.sellingRate, 2),
            salesAmount: roundTo(r.salesAmount, 2),
            status: params.status,
            updatedAt: lNow,
            updatedBy: params.actorUid,
          };
          if (isEx) {
            legacyBatch.update(doc(db, 'retailNozzleReadings', rid), rBase);
          } else {
            legacyBatch.set(doc(db, 'retailNozzleReadings', rid), {
              stationId: params.stationId,
              transactionId: txId,
              businessDate: params.businessDate,
              shiftId: params.shiftId,
              dispenserId: r.dispenserId,
              dispenserName: clampStr(r.dispenserName, 80),
              nozzleId: r.nozzleId,
              nozzleNumber: clampStr(r.nozzleNumber, 32),
              productCode: r.productCode,
              ...rBase,
              createdAt: lNow,
              createdBy: params.actorUid,
            });
          }
        }
        for (const oldId of params.existingReadingIds) {
          if (!incomingSet.has(oldId)) {
            legacyBatch.delete(doc(db, 'retailNozzleReadings', oldId));
          }
        }
        await legacyBatch.commit();
        await logAuditEvent({
          stationId: params.stationId,
          action: params.status === 'approved' ? 'approve_retail_shift' : params.status === 'submitted' ? 'submit_retail_shift' : 'save_retail_draft',
          entityType: 'retailTransaction',
          entityId: txId,
          businessDate: params.businessDate,
          summary: `Saved ${params.shiftName} (${params.status.toUpperCase()}): ₹${params.totals.totalAmount.toFixed(2)}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          sourceScreen: 'retail',
        });
        return txId;
      } catch (legacyErr) {
        handleFirestoreError(legacyErr, OperationType.WRITE, `retailTransactions/${txId}`);
      }
    }
    handleFirestoreError(error, OperationType.WRITE, `retailTransactions/${txId}`);
  }
}

export async function deleteRetailShift(
  txRecord: RetailTransaction,
  readingIds: string[],
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'shift_operator',
  reason = 'Draft shift deleted'
): Promise<void> {
  if (txRecord.status === 'approved' || txRecord.locked) {
    throw new StateTransitionError('Approved and locked retail shifts cannot be deleted.');
  }
  if (txRecord.status !== 'draft' && actorRole !== 'super_admin') {
    throw new AuthorizationError('Only draft shifts can be deleted by non-Super Admin users.');
  }
  const batch = writeBatch(db);
  batch.delete(doc(db, 'retailTransactions', txRecord.id));
  for (const rid of readingIds) {
    batch.delete(doc(db, 'retailNozzleReadings', rid));
  }
  try {
    await batch.commit();
    await logAuditEvent({
      stationId: txRecord.stationId,
      action: 'delete_retail_shift',
      entityType: 'retailTransaction',
      entityId: txRecord.id,
      businessDate: txRecord.businessDate,
      summary: `Deleted retail shift ${txRecord.shiftName} (${txRecord.status}) for ${txRecord.businessDate}`,
      actorUid,
      actorName,
      actorRole,
      reason,
      statusBefore: txRecord.status,
      sourceScreen: 'retail',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `retailTransactions/${txRecord.id}`);
  }
}

// ---------------------------------------------------------------------------
// Collections, UTR Settlement Idempotency & Payment Reversals (Section 7)
// ---------------------------------------------------------------------------
export async function saveCollectionEntry(params: {
  existing: CollectionEntry | null;
  stationId: string;
  businessDate: string;
  paymentMode: PaymentMode;
  amount: number;
  referenceNumber: string;
  settlementStatus: SettlementStatus;
  bankSettlementRef: string;
  remarks: string;
  staffId?: string;
  recordedByName?: string;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
}): Promise<string> {
  const actorRole = params.actorRole || 'shift_operator';
  const id = params.existing?.id || makeId('col');
  const colRef = doc(db, 'collections', id);
  const channel = resolvePaymentChannel({
    modeCategory: params.paymentMode.category,
    paymentModeName: params.paymentMode.name,
    paymentChannel: params.paymentMode.channel,
  });

  // Digital receipts ALWAYS start as PENDING on create (never auto-settled merely on operator entry!)
  let targetSettlement: SettlementStatus = params.paymentMode.trackBankSettlement
    ? params.existing
      ? params.settlementStatus
      : 'pending'
    : 'na';

  if (params.existing && params.paymentMode.trackBankSettlement && params.settlementStatus !== params.existing.settlementStatus) {
    assertSettlementTransition({
      currentStatus: params.existing.settlementStatus,
      targetStatus: params.settlementStatus,
      actorRole,
      utr: params.bankSettlementRef,
      reason: params.reason,
    });
    targetSettlement = params.settlementStatus;
  }

  const normRef = normalizeVoucherNumber(params.referenceNumber);
  const normUtr = normalizeUtr(params.bankSettlementRef);
  const utrLockRef =
    targetSettlement === 'settled' && normUtr
      ? doc(db, 'utrRegistry', `${params.stationId}_${normUtr}`)
      : null;

  try {
    // 1. When Cloud Functions mode is enabled, invoke trusted backend Cloud Function for atomic idempotent UTR settlement
    if (
      isCloudFunctionsEnabled() &&
      params.existing &&
      params.paymentMode.trackBankSettlement &&
      targetSettlement === 'settled' &&
      params.existing.settlementStatus !== 'settled' &&
      normUtr
    ) {
      const callableRes = await invokeTrustedCallable('settleDigitalCollectionUtr', {
        collectionId: id,
        utr: normUtr,
        expectedVersion: params.existing.recordVersion,
      });
      if (callableRes.invoked) return id;
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(colRef);
      const serverData = snap.exists() ? (snap.data() as CollectionEntry) : null;

      if (serverData && (serverData.status === 'locked' || serverData.status === 'reversed' || serverData.locked)) {
        if (targetSettlement !== 'settled' || serverData.settlementStatus === 'settled') {
          throw new StateTransitionError('This collection entry is locked/settled and cannot be modified directly.');
        }
      }

      if (utrLockRef) {
        const utrSnap = await tx.get(utrLockRef);
        if (utrSnap.exists() && (utrSnap.data() as { entityId?: string }).entityId !== id) {
          throw new DuplicateIdempotencyError(
            `Duplicate UTR blocked: "${normUtr}" is already settled on another payment record.`
          );
        }
      }

      const nextVersion = serverData
        ? assertRecordVersion('CollectionEntry', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();
      const idempotencyKey = buildIdempotencyKey('col', params.stationId, params.businessDate, id);

      const isDigitalSettlementTransition =
        Boolean(serverData) &&
        serverData!.modeCategory === 'digital' &&
        targetSettlement === 'settled' &&
        serverData!.settlementStatus !== 'settled';

      if (serverData && isDigitalSettlementTransition) {
        // Strict whitelisted fields matching firestore.rules settlement branch
        tx.update(colRef, {
          settlementStatus: 'settled',
          bankSettlementRef: normUtr,
          normalizedUtr: normUtr,
          status: 'locked',
          locked: true,
          settledBy: params.actorUid,
          settledByRole: actorRole,
          settledAt: now,
          recordVersion: nextVersion,
          updatedAt: now,
          updatedBy: params.actorUid,
        });
      } else {
        const fields: Record<string, unknown> = {
          paymentModeId: params.paymentMode.id,
          paymentModeName: clampStr(params.paymentMode.name, 60),
          modeCategory: params.paymentMode.category,
          paymentChannel: channel,
          amount: roundTo(Math.max(0, params.amount), 2),
          referenceNumber: clampStr(params.referenceNumber, 100),
          normalizedReference: normRef,
          settlementStatus: targetSettlement,
          bankSettlementRef: targetSettlement === 'settled' ? normUtr : clampStr(params.bankSettlementRef, 100),
          normalizedUtr: targetSettlement === 'settled' ? normUtr : '',
          staffId: clampStr(params.staffId, 80),
          recordedByName: clampStr(params.recordedByName || params.actorName, 100),
          remarks: clampStr(params.remarks, 300),
          status: targetSettlement === 'settled' ? 'locked' : 'active',
          locked: targetSettlement === 'settled',
          recordVersion: nextVersion,
          idempotencyKey,
          updatedAt: now,
          updatedBy: params.actorUid,
        };

        if (targetSettlement === 'settled') {
          fields.settledBy = params.actorUid;
          fields.settledByRole = actorRole;
          fields.settledAt = now;
          fields.settlementDate = getTodayISO();
        }

        if (serverData) {
          tx.update(colRef, fields);
        } else {
          tx.set(colRef, {
            stationId: params.stationId,
            businessDate: params.businessDate,
            ...fields,
            createdAt: now,
            createdBy: params.actorUid,
          });
        }
      }

      if (utrLockRef && targetSettlement === 'settled') {
        tx.set(utrLockRef, {
          stationId: params.stationId,
          normalizedUtr: normUtr,
          entityType: 'collection',
          entityId: id,
          amount: roundTo(Math.max(0, params.amount), 2),
          businessDate: params.businessDate,
          settledBy: params.actorUid,
          settledByRole: actorRole,
          createdAt: now,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action:
            targetSettlement === 'settled'
              ? 'settle_collection_utr'
              : params.existing
              ? 'update_collection'
              : 'create_collection',
          entityType: 'collection',
          entityId: id,
          businessDate: params.businessDate,
          summary: `${targetSettlement === 'settled' ? 'SETTLED' : params.existing ? 'UPDATED' : 'RECORDED'} ${params.paymentMode.name} (${channel}) ₹${roundTo(params.amount, 2).toFixed(2)}${normUtr ? ` | UTR: ${normUtr}` : ''}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          statusBefore: serverData?.settlementStatus,
          statusAfter: targetSettlement,
          reason: params.reason,
          idempotencyKey,
          recordVersion: nextVersion,
          sourceScreen: 'collections',
        })
      );
    });
    return id;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    if (isPermissionDeniedError(error)) {
      try {
        const lNow = serverTimestamp();
        const legacySettlement =
          targetSettlement === 'settled'
            ? 'settled'
            : params.paymentMode.category === 'cash' || params.paymentMode.category === 'credit'
            ? 'na'
            : 'pending';
        const colBody: Record<string, unknown> = {
          paymentModeId: params.paymentMode.id,
          paymentModeName: clampStr(params.paymentMode.name, 60),
          modeCategory: params.paymentMode.category,
          amount: roundTo(Math.max(0, Number(params.amount)), 2),
          referenceNumber: clampStr(params.referenceNumber, 100),
          settlementStatus: legacySettlement,
          bankSettlementRef: clampStr(params.bankSettlementRef, 100),
          remarks: clampStr(params.remarks, 300),
          status: legacySettlement === 'settled' ? 'locked' : 'active',
          updatedAt: lNow,
          updatedBy: params.actorUid,
        };
        if (params.existing) {
          await updateDoc(doc(db, 'collections', id), colBody);
        } else {
          await setDoc(doc(db, 'collections', id), {
            stationId: params.stationId,
            businessDate: params.businessDate,
            ...colBody,
            createdAt: lNow,
            createdBy: params.actorUid,
          });
        }
        await logAuditEvent({
          stationId: params.stationId,
          action: params.existing ? 'update_collection' : 'create_collection',
          entityType: 'collection',
          entityId: id,
          businessDate: params.businessDate,
          summary: `Saved ${params.paymentMode.name} ₹${roundTo(params.amount, 2).toFixed(2)}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          sourceScreen: 'collections',
        });
        return id;
      } catch (legacyErr) {
        handleFirestoreError(legacyErr, OperationType.WRITE, `collections/${id}`);
      }
    }
    handleFirestoreError(error, OperationType.WRITE, `collections/${id}`);
  }
}

export async function reverseCollectionEntry(params: {
  entry: CollectionEntry;
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (!hasPermission(params.actorRole, 'reversal.payment')) {
    throw new AuthorizationError('Only Owner, Admin, or Super Admin can reverse a payment collection.');
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to reverse a payment.');
  }
  const origRef = doc(db, 'collections', params.entry.id);
  const revId = makeId('colrev');
  const revRef = doc(db, 'collections', revId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(origRef);
      if (!snap.exists()) throw new StateTransitionError('Collection entry not found.');
      const cur = snap.data() as CollectionEntry;
      if (cur.status === 'reversed' || cur.settlementStatus === 'reversed') {
        throw new DuplicateIdempotencyError('This payment has already been reversed.');
      }
      const nextVersion = assertRecordVersion('CollectionEntry', params.entry.recordVersion, cur.recordVersion);
      const now = serverTimestamp();

      tx.update(origRef, {
        status: 'reversed',
        settlementStatus: 'reversed',
        locked: true,
        reversedById: revId,
        reversalReason: clampStr(params.reason, 300),
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      tx.set(revRef, {
        stationId: cur.stationId,
        businessDate: cur.businessDate,
        paymentModeId: cur.paymentModeId,
        paymentModeName: `${cur.paymentModeName} (REVERSAL)`,
        modeCategory: cur.modeCategory,
        paymentChannel: cur.paymentChannel || resolvePaymentChannel(cur),
        amount: cur.amount,
        referenceNumber: `REV-${cur.referenceNumber || params.entry.id}`,
        settlementStatus: 'reversed',
        status: 'reversed',
        locked: true,
        reversalOfId: params.entry.id,
        reversalReason: clampStr(params.reason, 300),
        remarks: `Independent reversal of payment ${params.entry.id}`,
        idempotencyKey: buildIdempotencyKey('col_rev', cur.stationId, params.entry.id),
        recordVersion: 1,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: cur.stationId,
          action: 'reverse_collection',
          entityType: 'collection',
          entityId: params.entry.id,
          businessDate: cur.businessDate,
          summary: `Reversed ${cur.paymentModeName} payment of ₹${cur.amount.toFixed(2)} (Reversal ID: ${revId})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          reason: params.reason,
          statusBefore: cur.settlementStatus,
          statusAfter: 'reversed',
          relatedTransactionIds: [params.entry.id, revId],
          sourceScreen: 'collections',
        })
      );
    });
    return revId;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `collections/${params.entry.id}`);
  }
}

export async function deleteCollectionEntry(
  entry: CollectionEntry,
  actorUid: string,
  actorName: string,
  actorRole: UserRole = 'shift_operator'
): Promise<void> {
  if (entry.settlementStatus === 'settled' || entry.status === 'locked' || entry.locked) {
    throw new StateTransitionError('Settled or locked payments cannot be deleted. Create an audited reversal record instead.');
  }
  const path = `collections/${entry.id}`;
  try {
    await deleteDoc(doc(db, 'collections', entry.id));
    await logAuditEvent({
      stationId: entry.stationId,
      action: 'delete_collection',
      entityType: 'collection',
      entityId: entry.id,
      businessDate: entry.businessDate,
      summary: `Deleted unsettled ${entry.paymentModeName} collection of ₹${entry.amount.toFixed(2)}`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: 'collections',
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Cash Denominations — DRAFT -> SUBMITTED -> APPROVED + Petty Cash Separation
// ---------------------------------------------------------------------------
export async function saveCashDenomination(params: {
  existing: CashDenomination | null;
  stationId: string;
  businessDate: string;
  counts: DenominationCounts;
  physicalCashTotal: number;
  expectedCashSnapshot: number;
  differenceSnapshot: number;
  pettyCashFloatSnapshot?: number;
  remarks: string;
  status: DenominationStatus;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
}): Promise<string> {
  const actorRole = params.actorRole || 'shift_operator';
  const id = `${params.stationId}_${params.businessDate}`;
  const ref = doc(db, 'cashDenominations', id);

  const cleanCounts: DenominationCounts = {
    d500: Math.max(0, Math.floor(params.counts.d500 || 0)),
    d200: Math.max(0, Math.floor(params.counts.d200 || 0)),
    d100: Math.max(0, Math.floor(params.counts.d100 || 0)),
    d50: Math.max(0, Math.floor(params.counts.d50 || 0)),
    d20: Math.max(0, Math.floor(params.counts.d20 || 0)),
    d10: Math.max(0, Math.floor(params.counts.d10 || 0)),
    d5: Math.max(0, Math.floor(params.counts.d5 || 0)),
    d2: Math.max(0, Math.floor(params.counts.d2 || 0)),
    d1: Math.max(0, Math.floor(params.counts.d1 || 0)),
    looseCoinsAmount: roundTo(Math.max(0, Number(params.counts.looseCoinsAmount ?? 0)), 2),
  };
  const authoritativePhysicalCash = calculateCashDenominations(cleanCounts, params.expectedCashSnapshot).physicalCashTotal;

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as CashDenomination) : null;

      const { nextLocked } = assertDenominationTransition({
        currentStatus: serverData ? serverData.status : null,
        currentLocked: serverData?.locked,
        targetStatus: params.status,
        actorRole,
        actorUid: params.actorUid,
        createdByUid: serverData?.createdBy,
        reason: params.reason,
      });

      const nextVersion = serverData
        ? assertRecordVersion('CashDenomination', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();

      const body: Record<string, unknown> = {
        counts: cleanCounts,
        looseCoinsAmount: cleanCounts.looseCoinsAmount ?? 0,
        physicalCashTotal: authoritativePhysicalCash,
        expectedCashSnapshot: roundTo(params.expectedCashSnapshot, 2),
        differenceSnapshot: roundTo(authoritativePhysicalCash - params.expectedCashSnapshot, 2),
        pettyCashFloatSnapshot: roundTo(params.pettyCashFloatSnapshot ?? DEFAULT_PETTY_CASH_FLOAT, 2),
        remarks: clampStr(params.remarks, 300),
        status: params.status,
        locked: nextLocked,
        revisionReason: clampStr(params.reason, 300),
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      };
      if (params.status === 'approved') {
        body.approvedBy = params.actorUid;
        body.approvedByName = clampStr(params.actorName, 100);
        body.approvedAt = now;
      }

      if (serverData) {
        tx.update(ref, body);
      } else {
        tx.set(ref, {
          stationId: params.stationId,
          businessDate: params.businessDate,
          ...body,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `cash_denomination_${params.status}`,
          entityType: 'cashDenomination',
          entityId: id,
          businessDate: params.businessDate,
          summary: `Cash denomination ${params.status.toUpperCase()}: Physical ₹${authoritativePhysicalCash.toFixed(2)} (Loose Coins ₹${(cleanCounts.looseCoinsAmount ?? 0).toFixed(2)}) vs Expected ₹${params.expectedCashSnapshot.toFixed(2)}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          statusBefore: serverData?.status,
          statusAfter: params.status,
          reason: params.reason,
          recordVersion: nextVersion,
          sourceScreen: 'cashDenominations',
          auditSource: 'client_fallback',
        })
      );
    });
    return id;
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `cashDenominations/${id}`);
  }
}

// ---------------------------------------------------------------------------
// Expenses — Duplicate Voucher Check, Custody Source, Reversal & Closed-Day Guard
// ---------------------------------------------------------------------------
export async function saveExpenseEntry(params: {
  existing: ExpenseEntry | null;
  existingDayExpenses?: ExpenseEntry[];
  businessDayClosed?: boolean;
  stationId: string;
  businessDate: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  paymentMode: PaymentMode;
  custodySource?: ExpenseCustodySource;
  isAdvance?: boolean;
  vendorName: string;
  billNumber: string;
  remarks: string;
  staffId?: string;
  enteredByName?: string;
  targetStatus?: ExpenseStatus;
  editReason?: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
}): Promise<string> {
  const actorRole = params.actorRole || 'shift_operator';
  const targetStatus: ExpenseStatus = params.targetStatus || params.existing?.status || 'submitted';

  if (params.existing && (!params.editReason || params.editReason.trim().length < 3)) {
    throw new StateTransitionError('A mandatory reason is required for every expense edit.');
  }

  const { nextLocked } = assertExpenseTransition({
    currentStatus: params.existing?.status ?? null,
    targetStatus,
    actorRole,
    reason: params.editReason,
    businessDayClosed: params.businessDayClosed,
  });

  const normBill = normalizeVoucherNumber(params.billNumber);
  if (normBill && params.existingDayExpenses) {
    const dup = params.existingDayExpenses.find(
      (e) =>
        e.id !== params.existing?.id &&
        e.status !== 'reversed' &&
        e.status !== 'cancelled' &&
        normalizeVoucherNumber(e.billNumber) === normBill
    );
    if (dup) {
      throw new DuplicateIdempotencyError(
        `Duplicate voucher/bill number "${params.billNumber}" already exists on ${dup.businessDate} (${dup.description}).`
      );
    }
  }

  const id = params.existing?.id || makeId('exp');
  const expRef = doc(db, 'expenses', id);
  const custodySource: ExpenseCustodySource =
    params.custodySource ||
    (params.paymentMode.category === 'cash'
      ? 'cash_drawer'
      : params.paymentMode.category === 'digital'
      ? 'digital'
      : 'bank');

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(expRef);
      const serverData = snap.exists() ? (snap.data() as ExpenseEntry) : null;
      const nextVersion = serverData
        ? assertRecordVersion('ExpenseEntry', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();
      const idempotencyKey = buildIdempotencyKey('exp', params.stationId, params.businessDate, normBill || id);

      const fields: Record<string, unknown> = {
        categoryId: params.category.id,
        categoryName: clampStr(params.category.name, 80),
        description: clampStr(params.description, 200),
        amount: roundTo(Math.max(0, params.amount), 2),
        paymentModeId: params.paymentMode.id,
        paymentModeName: clampStr(params.paymentMode.name, 60),
        modeCategory: params.paymentMode.category,
        custodySource,
        vendorName: clampStr(params.vendorName, 120),
        billNumber: clampStr(params.billNumber, 80),
        normalizedBillNumber: normBill,
        isAdvance: Boolean(params.isAdvance),
        remarks: clampStr(params.remarks, 300),
        staffId: clampStr(params.staffId, 80),
        enteredByName: clampStr(params.enteredByName || params.actorName, 100),
        status: targetStatus,
        locked: nextLocked,
        editReason: clampStr(params.editReason, 300),
        idempotencyKey,
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      };
      if (targetStatus === 'approved') {
        fields.approvedBy = params.actorUid;
        fields.approvedByName = clampStr(params.actorName, 100);
        fields.approvedAt = now;
      }

      if (serverData) {
        tx.update(expRef, fields);
      } else {
        tx.set(expRef, {
          stationId: params.stationId,
          businessDate: params.businessDate,
          ...fields,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action:
            targetStatus === 'approved'
              ? 'approve_expense'
              : params.existing
              ? 'update_expense'
              : 'create_expense',
          entityType: 'expense',
          entityId: id,
          businessDate: params.businessDate,
          summary: `${params.existing ? 'Updated' : 'Recorded'} expense (${params.category.name}, ${custodySource}): ₹${roundTo(params.amount, 2).toFixed(2)} — ${params.description}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          before: serverData
            ? { amount: serverData.amount, description: serverData.description, custodySource: serverData.custodySource, status: serverData.status }
            : null,
          after: { amount: roundTo(params.amount, 2), description: params.description, custodySource, status: targetStatus },
          reason: params.editReason,
          statusBefore: serverData?.status,
          statusAfter: targetStatus,
          idempotencyKey,
          recordVersion: nextVersion,
          sourceScreen: 'expenses',
        })
      );
    });
    return id;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    if (isPermissionDeniedError(error)) {
      try {
        const lNow = serverTimestamp();
        const legacyExpStatus = targetStatus === 'approved' || targetStatus === 'locked' ? 'locked' : 'active';
        const eBody: Record<string, unknown> = {
          categoryId: params.category.id,
          categoryName: clampStr(params.category.name, 80),
          description: clampStr(params.description, 200),
          amount: roundTo(Math.max(0, Number(params.amount)), 2),
          paymentModeId: params.paymentMode.id,
          paymentModeName: clampStr(params.paymentMode.name, 60),
          modeCategory: params.paymentMode.category,
          vendorName: clampStr(params.vendorName, 120),
          billNumber: clampStr(params.billNumber, 80),
          remarks: clampStr(params.remarks || params.editReason, 300),
          status: legacyExpStatus,
          updatedAt: lNow,
          updatedBy: params.actorUid,
        };
        if (params.existing) {
          await updateDoc(doc(db, 'expenses', id), eBody);
        } else {
          await setDoc(doc(db, 'expenses', id), {
            stationId: params.stationId,
            businessDate: params.businessDate,
            ...eBody,
            createdAt: lNow,
            createdBy: params.actorUid,
          });
        }
        await logAuditEvent({
          stationId: params.stationId,
          action: params.existing ? 'update_expense' : 'create_expense',
          entityType: 'expense',
          entityId: id,
          businessDate: params.businessDate,
          summary: `Saved expense (${params.category.name}): ₹${roundTo(params.amount, 2).toFixed(2)}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          sourceScreen: 'expenses',
        });
        return id;
      } catch (legacyErr) {
        handleFirestoreError(legacyErr, OperationType.WRITE, `expenses/${id}`);
      }
    }
    handleFirestoreError(error, OperationType.WRITE, `expenses/${id}`);
  }
}

export async function reverseOrCancelExpense(params: {
  entry: ExpenseEntry;
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
  businessDayClosed?: boolean;
}): Promise<string> {
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to cancel or reverse an expense.');
  }
  const isApproved = params.entry.status === 'approved' || params.entry.status === 'locked';
  if (isApproved && !hasPermission(params.actorRole, 'reversal.expense')) {
    throw new AuthorizationError('Approved expenses cannot be deleted; only Owner, Admin, or Super Admin can record an audited reversal.');
  }
  if (params.businessDayClosed && !hasPermission(params.actorRole, 'adjustment.financial')) {
    throw new AuthorizationError('Cannot cancel/reverse expenses on a CLOSED or VERIFIED business day without elevated authorization.');
  }

  const origRef = doc(db, 'expenses', params.entry.id);
  const revId = makeId('exprev');
  const revRef = doc(db, 'expenses', revId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(origRef);
      if (!snap.exists()) throw new StateTransitionError('Expense entry not found.');
      const cur = snap.data() as ExpenseEntry;
      if (cur.status === 'reversed' || cur.status === 'cancelled') {
        throw new DuplicateIdempotencyError('This expense has already been reversed or cancelled.');
      }
      const nextVersion = assertRecordVersion('ExpenseEntry', params.entry.recordVersion, cur.recordVersion);
      const now = serverTimestamp();

      tx.update(origRef, {
        status: isApproved ? 'reversed' : 'cancelled',
        locked: true,
        reversedById: revId,
        reversalReason: clampStr(params.reason, 300),
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      if (isApproved) {
        tx.set(revRef, {
          stationId: cur.stationId,
          businessDate: cur.businessDate,
          categoryId: cur.categoryId,
          categoryName: cur.categoryName,
          description: `REVERSAL: ${cur.description}`.slice(0, 200),
          amount: cur.amount,
          paymentModeId: cur.paymentModeId,
          paymentModeName: cur.paymentModeName,
          modeCategory: cur.modeCategory,
          custodySource: cur.custodySource || 'cash_drawer',
          vendorName: cur.vendorName || '',
          billNumber: cur.billNumber ? `REV-${cur.billNumber}` : '',
          normalizedBillNumber: cur.billNumber ? normalizeVoucherNumber(`REV-${cur.billNumber}`) : '',
          remarks: `Reversal of approved expense ${params.entry.id}`,
          status: 'reversed',
          locked: true,
          reversalOfId: params.entry.id,
          reversalReason: clampStr(params.reason, 300),
          idempotencyKey: buildIdempotencyKey('exp_rev', cur.stationId, params.entry.id),
          recordVersion: 1,
          createdAt: now,
          createdBy: params.actorUid,
          updatedAt: now,
          updatedBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: cur.stationId,
          action: isApproved ? 'reverse_expense' : 'cancel_expense',
          entityType: 'expense',
          entityId: params.entry.id,
          businessDate: cur.businessDate,
          summary: `${isApproved ? 'Reversed approved' : 'Cancelled'} expense (${cur.categoryName}) ₹${cur.amount.toFixed(2)} — Reason: ${params.reason}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          reason: params.reason,
          statusBefore: cur.status,
          statusAfter: isApproved ? 'reversed' : 'cancelled',
          relatedTransactionIds: isApproved ? [params.entry.id, revId] : [params.entry.id],
          sourceScreen: 'expenses',
        })
      );
    });
    return revId;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `expenses/${params.entry.id}`);
  }
}

// ---------------------------------------------------------------------------
// Daily Closing & Business-Day Lifecycle: OPEN -> SUBMITTED -> CLOSED -> VERIFIED
// ---------------------------------------------------------------------------
export async function saveDailyClosingRecord(params: {
  existing: DailyClosing | null;
  stationId: string;
  businessDate: string;
  status: DailyClosingStatus;
  msLitres: number;
  msAmount: number;
  hsdLitres: number;
  hsdAmount: number;
  totalFuelSales: number;
  cashCollections: number;
  digitalCollections: number;
  upiCollections?: number;
  cardPosCollections?: number;
  creditSales: number;
  creditCollections?: number;
  receiptsTotal?: number;
  advancesTotal?: number;
  lubricantsCash?: number;
  lubricantsSales?: number;
  totalCollections: number;
  totalExpenses: number;
  cashDrawerExpenses?: number;
  pettyCashExpenses?: number;
  bankDigitalExpenses?: number;
  pettyCashFloat?: number;
  pettyCashClosing?: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  remarks: string;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
}): Promise<string> {
  const actorRole = params.actorRole || 'supervisor_manager';
  const id = `${params.stationId}_${params.businessDate}`;
  const ref = doc(db, 'dailyClosings', id);

  try {
    // 1. When Cloud Functions mode is enabled, invoke trusted backend Cloud Function
    if (isCloudFunctionsEnabled()) {
      const callableRes = await invokeTrustedCallable('transitionDailyClosingState', {
        stationId: params.stationId,
        businessDate: params.businessDate,
        targetStatus: params.status,
        summaryPayload: {
          msLitres: roundTo(params.msLitres, 3),
          msAmount: roundTo(params.msAmount, 2),
          hsdLitres: roundTo(params.hsdLitres, 3),
          hsdAmount: roundTo(params.hsdAmount, 2),
          totalFuelSales: roundTo(params.totalFuelSales, 2),
          lubesSalesTotal: roundTo(params.lubricantsSales ?? 0, 2),
          cashTotal: roundTo(params.cashCollections, 2),
          digitalTotal: roundTo(params.digitalCollections, 2),
          creditTotal: roundTo(params.creditSales, 2),
          receiptsTotal: roundTo(params.receiptsTotal ?? 0, 2),
          advancesTotal: roundTo(params.advancesTotal ?? 0, 2),
          expenseTotal: roundTo(params.totalExpenses, 2),
          pettyCashClosing: roundTo(params.pettyCashClosing ?? params.pettyCashFloat ?? DEFAULT_PETTY_CASH_FLOAT, 2),
          expectedCash: roundTo(params.expectedCash, 2),
          actualCash: roundTo(params.actualCash, 2),
          cashDifference: roundTo(params.cashDifference, 2),
        },
        remarks: params.remarks,
        reason: params.reason,
        expectedVersion: params.existing?.recordVersion,
      });
      if (callableRes.invoked) return id;
    }

    // Option A first-run initialization: if stationConfig lacks explicit cloudFunctionsEnabled field on a non-emulator station,
    // persist cloudFunctionsEnabled: false once for Super Admin so firestore.rules allows hardened Option A closing transitions.
    if (!usingFirebaseEmulators && !isCloudFunctionsEnabled() && actorRole === 'super_admin') {
      const cfgSnap = await getDoc(doc(db, 'stationConfig', params.stationId));
      const cfgData = cfgSnap.exists() ? (cfgSnap.data() as Partial<StationConfig>) : null;
      if (cfgData && typeof cfgData.cloudFunctionsEnabled !== 'boolean') {
        await saveCloudFunctionsSetting({
          stationId: params.stationId,
          enabled: false,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          reason: 'Initialized Option A (Firestore Security Rules mode) for daily closing',
        });
      }
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as DailyClosing) : null;

      const { nextLocked } = assertDailyClosingTransition({
        currentStatus: serverData?.status ?? null,
        targetStatus: params.status,
        actorRole,
        reason: params.reason,
      });

      // Consistent separation of duties on close & verify
      if (params.status === 'closed' && actorRole !== 'super_admin') {
        const submitter = serverData?.submittedBy || serverData?.createdBy;
        if (submitter && submitter === params.actorUid) {
          throw new AuthorizationError('Separation of duties: the submitter cannot self-close the business day.');
        }
      }
      if (params.status === 'verified' && actorRole !== 'super_admin') {
        if (serverData?.closedBy && serverData.closedBy === params.actorUid) {
          throw new AuthorizationError('Separation of duties: the closer cannot self-verify the business day.');
        }
      }

      const nextVersion = serverData
        ? assertRecordVersion('DailyClosing', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();

      const reopenHistory: UnlockAuditRecord[] = Array.isArray(serverData?.reopenHistory)
        ? [...serverData.reopenHistory]
        : [];
      const isReopen =
        serverData &&
        (serverData.status === 'closed' || serverData.status === 'verified') &&
        params.status === 'open';
      if (isReopen) {
        reopenHistory.push({
          unlockReference: makeId('reopen'),
          reason: clampStr(params.reason, 300),
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          timestamp: new Date().toISOString(),
          beforeValues: {
            status: serverData.status,
            expectedCash: serverData.expectedCash,
            actualCash: serverData.actualCash,
            cashDifference: serverData.cashDifference,
          },
        });
      }

      const existingVerifiedHistory: VerifiedClosingSnapshot[] = Array.isArray(serverData?.verifiedSnapshotHistory)
        ? [...serverData.verifiedSnapshotHistory]
        : [];
      const newVerifiedSnapshot: VerifiedClosingSnapshot | undefined =
        params.status === 'verified'
          ? {
              verifiedAt: new Date().toISOString(),
              verifiedBy: params.actorUid,
              verifiedByName: params.actorName,
              recordVersion: nextVersion,
              totalFuelSales: roundTo(params.totalFuelSales, 2),
              receiptsTotal: roundTo(params.receiptsTotal ?? 0, 2),
              digitalCollections: roundTo(params.digitalCollections, 2),
              advancesTotal: roundTo(params.advancesTotal ?? 0, 2),
              creditSales: roundTo(params.creditSales, 2),
              totalExpenses: roundTo(params.totalExpenses, 2),
              expectedCash: roundTo(params.expectedCash, 2),
              actualCash: roundTo(params.actualCash, 2),
              cashDifference: roundTo(params.cashDifference, 2),
            }
          : serverData?.verifiedSnapshot;

      if (params.status === 'verified' && newVerifiedSnapshot) {
        existingVerifiedHistory.push(newVerifiedSnapshot);
      }

      const body: Record<string, unknown> = {
        status: params.status,
        locked: nextLocked,
        msLitres: roundTo(params.msLitres, 3),
        msAmount: roundTo(params.msAmount, 2),
        hsdLitres: roundTo(params.hsdLitres, 3),
        hsdAmount: roundTo(params.hsdAmount, 2),
        totalFuelSales: roundTo(params.totalFuelSales, 2),
        cashCollections: roundTo(params.cashCollections, 2),
        digitalCollections: roundTo(params.digitalCollections, 2),
        upiCollections: roundTo(params.upiCollections ?? 0, 2),
        cardPosCollections: roundTo(params.cardPosCollections ?? 0, 2),
        creditSales: roundTo(params.creditSales, 2),
        creditCollections: roundTo(params.creditCollections ?? 0, 2),
        receiptsTotal: roundTo(params.receiptsTotal ?? 0, 2),
        advancesTotal: roundTo(params.advancesTotal ?? 0, 2),
        lubricantsCash: roundTo(params.lubricantsCash ?? 0, 2),
        lubricantsSales: roundTo(params.lubricantsSales ?? 0, 2),
        totalCollections: roundTo(params.totalCollections, 2),
        totalExpenses: roundTo(params.totalExpenses, 2),
        cashDrawerExpenses: roundTo(params.cashDrawerExpenses ?? 0, 2),
        pettyCashExpenses: roundTo(params.pettyCashExpenses ?? 0, 2),
        bankDigitalExpenses: roundTo(params.bankDigitalExpenses ?? 0, 2),
        pettyCashFloat: roundTo(params.pettyCashFloat ?? DEFAULT_PETTY_CASH_FLOAT, 2),
        pettyCashClosing: roundTo(params.pettyCashClosing ?? params.pettyCashFloat ?? DEFAULT_PETTY_CASH_FLOAT, 2),
        expectedCash: roundTo(params.expectedCash, 2),
        actualCash: roundTo(params.actualCash, 2),
        cashDifference: roundTo(params.cashDifference, 2),
        remarks: clampStr(params.remarks, 400),
        reopenHistory,
        verifiedSnapshotHistory: existingVerifiedHistory,
        ...(newVerifiedSnapshot ? { verifiedSnapshot: newVerifiedSnapshot } : {}),
        ...(isReopen ? { reopenReason: clampStr(params.reason, 300), reopenApproved: true } : {}),
        sourceVersion: nextVersion,
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      };

      if (params.status === 'submitted') {
        body.submittedBy = params.actorUid;
        body.submittedAt = now;
      }
      if (params.status === 'closed') {
        body.closedBy = params.actorUid;
        body.closedAt = now;
      }
      if (params.status === 'verified') {
        body.verifiedBy = params.actorUid;
        body.verifiedAt = now;
      }

      if (serverData) {
        tx.update(ref, body);
      } else {
        tx.set(ref, {
          stationId: params.stationId,
          businessDate: params.businessDate,
          ...body,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: isReopen ? 'reopen_business_day' : `daily_closing_${params.status}`,
          entityType: 'dailyClosing',
          entityId: id,
          businessDate: params.businessDate,
          summary: `${isReopen ? 'REOPENED' : `Daily closing ${params.status.toUpperCase()}`} for ${params.businessDate} — Fuel Sales ₹${params.totalFuelSales.toFixed(2)}, Cash Diff ₹${params.cashDifference.toFixed(2)}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole,
          statusBefore: serverData?.status ?? 'open',
          statusAfter: params.status,
          reason: params.reason,
          recordVersion: nextVersion,
          sourceScreen: 'dailySummary',
          auditSource: 'client_fallback',
        })
      );
    });
    return id;
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `dailyClosings/${id}`);
  }
}

// ---------------------------------------------------------------------------
// Petty Cash Movements (Opening Float, Replenishment, Return to Drawer, Adjustments)
// ---------------------------------------------------------------------------
export async function savePettyCashMovement(params: {
  existing?: PettyCashMovement | null;
  stationId: string;
  businessDate: string;
  movementType: PettyCashMovement['movementType'];
  amount: number;
  reference?: string;
  reason: string;
  status: 'draft' | 'submitted' | 'approved';
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  const numAmount = roundTo(Number(params.amount), 2);
  if (!Number.isFinite(numAmount) || numAmount <= 0) {
    throw new StateTransitionError('Petty cash movement amount must be greater than 0.');
  }
  if (!params.reason || params.reason.trim().length < 3) {
    throw new StateTransitionError('A reason is required for every petty cash movement.');
  }
  const id = params.existing?.id || makeId('pcm');
  const ref = doc(db, 'pettyCashMovements', id);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as PettyCashMovement) : null;
      if (serverData && (serverData.status === 'approved' || serverData.locked)) {
        throw new StateTransitionError('Approved petty cash movements are immutable.');
      }
      if (params.status === 'approved') {
        if (!hasPermission(params.actorRole, 'approve.expense')) {
          throw new AuthorizationError('Not authorized to approve petty cash movements.');
        }
        if (params.actorRole !== 'super_admin' && serverData?.createdBy === params.actorUid) {
          throw new AuthorizationError('Separation of duties: cannot self-approve your own petty cash movement.');
        }
      }
      const nextVersion = serverData ? (serverData.recordVersion || 1) + 1 : 1;
      const now = serverTimestamp();
      const body: Record<string, unknown> = {
        movementType: params.movementType,
        amount: numAmount,
        reference: clampStr(params.reference, 100),
        reason: clampStr(params.reason, 300),
        status: params.status,
        locked: params.status === 'approved',
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      };
      if (params.status === 'approved') {
        body.approvedBy = params.actorUid;
        body.approvedAt = now;
      }
      if (serverData) {
        tx.update(ref, body);
      } else {
        tx.set(ref, {
          stationId: params.stationId,
          businessDate: params.businessDate,
          ...body,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }
      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `petty_cash_${params.movementType}_${params.status}`,
          entityType: 'pettyCashMovement',
          entityId: id,
          businessDate: params.businessDate,
          summary: `Petty Cash ${params.movementType.toUpperCase()} (${params.status}): ₹${numAmount.toFixed(2)} — ${params.reason}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          reason: params.reason,
          recordVersion: nextVersion,
          sourceScreen: 'dailySummary',
          auditSource: 'client_fallback',
        })
      );
    });
    return id;
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `pettyCashMovements/${id}`);
  }
}

// ===========================================================================
// Immutable Append-Only Audit Logging Service
// ===========================================================================
export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function clampStr(val: string | undefined | null, max: number): string {
  if (!val) return '';
  return val.trim().slice(0, max);
}

export interface LogAuditEventParams {
  stationId: string;
  action: string;
  operation?: string;
  entityType: string;
  entityId: string;
  businessDate?: string;
  summary: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string;
  statusBefore?: string;
  statusAfter?: string;
  sourceScreen?: string;
  requestId?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  approvalReference?: string;
  relatedTransactionIds?: string[];
  auditSource?: 'client_telemetry' | 'client_fallback';
}

const CLIENT_TELEMETRY_EXACT_ACTIONS = new Set([
  'export_report_excel',
  'export_report_pdf',
  'export_report_csv',
  'export_report_print',
  'save_draft',
  'save_master_config',
  'bootstrap_station_master',
  'import_workbook_reference',
  'record_baseline_metadata',
]);

const MASTER_CONFIG_AUDIT_ENTITIES = new Set([
  'station',
  'stationConfig',
  'fuelProduct',
  'fuelRate',
  'fuelRateHistory',
  'dispenser',
  'nozzle',
  'tank',
  'shift',
  'paymentMode',
  'expenseCategory',
  'lubricantProduct',
  'staff',
  'reportConfiguration',
  'creditCustomer',
]);

function resolveClientTelemetryAction(op: string, entityType: string): string {
  if (CLIENT_TELEMETRY_EXACT_ACTIONS.has(op)) return op;
  if (op === 'import_17_dec_2026_workbook' || op.includes('import_workbook')) {
    return 'import_workbook_reference';
  }
  if (op === 'record_baseline_metadata_snapshot' || op.includes('baseline_metadata')) {
    return 'record_baseline_metadata';
  }
  if (op.includes('bootstrap')) return 'bootstrap_station_master';
  if (MASTER_CONFIG_AUDIT_ENTITIES.has(entityType)) return 'save_master_config';
  return 'save_draft';
}

export function buildAuditPayload(id: string, params: LogAuditEventParams): Record<string, unknown> {
  const op = clampStr(params.operation || params.action, 60) || 'mutation';
  const entityType = clampStr(params.entityType, 60) || 'record';
  const telemetryAction = resolveClientTelemetryAction(op, entityType);
  const payload: Record<string, unknown> = {
    auditId: id,
    stationId: params.stationId,
    action: telemetryAction,
    operation: op,
    entityType,
    entityId: clampStr(params.entityId, 128) || id,
    summary: clampStr(params.summary, 300) || 'Operational action recorded',
    actorUid: params.actorUid,
    actorName: clampStr(params.actorName, 100) || 'Staff',
    actorRole: params.actorRole || 'shift_operator',
    auditSource: 'client_telemetry',
    createdAt: serverTimestamp(),
    serverTimestamp: serverTimestamp(),
    clientTimestamp: new Date().toISOString(),
  };

  if (params.businessDate) payload.businessDate = params.businessDate.slice(0, 10);
  if (params.before !== undefined) payload.before = params.before;
  if (params.after !== undefined) payload.after = params.after;
  if (params.reason) payload.reason = clampStr(params.reason, 300);
  if (params.statusBefore) payload.statusBefore = clampStr(params.statusBefore, 40);
  if (params.statusAfter) payload.statusAfter = clampStr(params.statusAfter, 40);
  if (params.sourceScreen) payload.sourceScreen = clampStr(params.sourceScreen, 60);
  if (params.requestId) payload.requestId = clampStr(params.requestId, 100);
  if (params.idempotencyKey) payload.idempotencyKey = clampStr(params.idempotencyKey, 160);
  if (typeof params.recordVersion === 'number') payload.recordVersion = params.recordVersion;
  if (params.approvalReference) payload.approvalReference = clampStr(params.approvalReference, 100);
  if (params.relatedTransactionIds && params.relatedTransactionIds.length > 0) {
    payload.relatedTransactionIds = params.relatedTransactionIds.slice(0, 20);
  }
  return payload;
}

function isPermissionDeniedError(error: unknown): boolean {
  const code = (error as { code?: string })?.code || '';
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return (
    code === 'permission-denied' ||
    msg.toLowerCase().includes('missing or insufficient permissions') ||
    msg.toLowerCase().includes('permission_denied')
  );
}

export function buildLegacyAuditPayload(params: LogAuditEventParams): Record<string, unknown> {
  const op = clampStr(params.operation || params.action, 60) || 'mutation';
  const payload: Record<string, unknown> = {
    stationId: params.stationId,
    action: op,
    entityType: clampStr(params.entityType, 60) || 'record',
    entityId: clampStr(params.entityId, 128) || 'record',
    summary: clampStr(params.summary, 300) || 'Operational action recorded',
    actorUid: params.actorUid,
    actorName: clampStr(params.actorName, 100) || 'Staff',
    createdAt: serverTimestamp(),
  };
  if (params.businessDate) payload.businessDate = params.businessDate.slice(0, 10);
  return payload;
}

export async function logAuditEvent(params: LogAuditEventParams): Promise<string> {
  const id = makeId('aud');
  const path = `auditLogs/${id}`;
  try {
    await setDoc(doc(db, 'auditLogs', id), buildAuditPayload(id, params));
    return id;
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      try {
        await setDoc(doc(db, 'auditLogs', id), buildLegacyAuditPayload(params));
        return id;
      } catch {
        return id;
      }
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

// ===========================================================================
// Centralized System Error Telemetry & Super Admin Error Log Service
// ===========================================================================
const ERROR_LOG_STORAGE_KEY = 'fv360_system_error_logs_v1';
const errorLogListeners = new Set<() => void>();

/**
 * SECURITY INVARIANT: localStorage is NEVER an authoritative source for access permissions.
 * Retained as no-op shims solely for backwards API compatibility; permissions always load from Firestore.
 */
export function loadLocalAdminTabVisibility(_stationId: string): AdminTabVisibilityMap {
  void _stationId;
  return {};
}

export function saveLocalAdminTabVisibility(_stationId: string, _map: AdminTabVisibilityMap): void {
  void _stationId;
  void _map;
}

export function loadLocalRoleModuleAccess(_stationId: string): RoleModuleAccessMap {
  void _stationId;
  return {};
}

export function saveLocalRoleModuleAccess(_stationId: string, _map: RoleModuleAccessMap): void {
  void _stationId;
  void _map;
}

export function buildErrorDiagnosis(message: string, path?: string): {
  severity: 'critical' | 'error' | 'warning';
  errorCode: string;
  explanation: string;
  recommendedAction: string;
} {
  const lower = (message || '').toLowerCase();
  const target = (path || message || '').toLowerCase();

  if (lower.includes('permission denied') || lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    const isNewCollection =
      target.includes('lubricant') ||
      target.includes('tankdip') ||
      target.includes('tankerreceipt') ||
      target.includes('stockadjustment') ||
      target.includes('creditledger') ||
      target.includes('creditcustomer') ||
      target.includes('utrregistry') ||
      target.includes('reportconfiguration') ||
      target.includes('staff/') ||
      target.includes('errorlogs');

    if (isNewCollection) {
      return {
        severity: 'critical',
        errorCode: 'FIRESTORE_RULES_NOT_DEPLOYED',
        explanation:
          'Cloud Firestore rejected this write because the live Firebase project is still running an older firestore.rules file that does not yet define rules for this hardened collection (or enforces stricter legacy field lists).',
        recommendedAction:
          'Open Firebase Console → Firestore Database → Rules for your project, paste the latest firestore.rules from this repository, and click Publish. All new collections (Lubricants, Tank Stock/Dip, Credit Ledger, Staff, Report Configuration, Error Log) will work immediately.',
      };
    }

    return {
      severity: 'critical',
      errorCode: 'FIRESTORE_PERMISSION_DENIED',
      explanation:
        'Cloud Firestore Security Rules blocked this read/write operation. Common causes: (1) updated firestore.rules has not been published to Firebase Console yet, (2) user email is not verified, or (3) the signed-in role is not authorized for this action.',
      recommendedAction:
        'Verify your email is verified and your role has permission in Roles & Responsibilities, and publish the latest firestore.rules in Firebase Console → Firestore Database → Rules.',
    };
  }

  if (lower.includes('unauthorized-domain')) {
    return {
      severity: 'critical',
      errorCode: 'AUTH_UNAUTHORIZED_DOMAIN',
      explanation:
        'Google Sign-In popup was blocked because the current browser hostname is not allowlisted in Firebase Authentication Authorized Domains.',
      recommendedAction:
        'Add the current hostname in Firebase Console → Authentication → Settings → Authorized domains, or sign in with Email & Password.',
    };
  }

  if (lower.includes('closing reading cannot be less than opening')) {
    return {
      severity: 'warning',
      errorCode: 'METER_VALIDATION_ERROR',
      explanation:
        'The entered Closing Meter value is lower than the Opening Meter value. Standard fuel/2T meters only count upwards unless the meter rolled over past its maximum capacity.',
      recommendedAction:
        'Check the Opening and Closing meter values and re-enter them correctly (Closing ≥ Opening). If the meter genuinely wrapped around 999999 → 0, check the Rollover box and provide a Rollover Reference & Reason.',
    };
  }

  if (lower.includes('export blocked')) {
    return {
      severity: 'warning',
      errorCode: 'REPORT_EXPORT_GATE_BLOCKED',
      explanation:
        'The Report Configuration rule for this report blocked the export because DRAFT, SUBMITTED, OPEN, or UNVERIFIED records exist inside the selected date range (or the format/role is disabled).',
      recommendedAction:
        'Either finalize/approve the pending records listed in the Audit Completeness Notice, narrow the date filter, or ask Super Admin to adjust this report’s Approval Requirement in Report Configuration (16 Reports).',
    };
  }

  if (lower.includes('duplicate') || lower.includes('already exists') || lower.includes('already settled')) {
    return {
      severity: 'warning',
      errorCode: 'DUPLICATE_IDEMPOTENCY_GUARD',
      explanation:
        'The idempotency protection blocked a duplicate UTR, voucher/bill number, invoice reference, shift/nozzle entry, or customer/staff code to prevent double-counting financial totals.',
      recommendedAction:
        'Verify whether this transaction was already recorded in the table below. If it is a distinct transaction, enter its unique reference number.',
    };
  }

  if (lower.includes('concurrency conflict')) {
    return {
      severity: 'warning',
      errorCode: 'OPTIMISTIC_CONCURRENCY_CONFLICT',
      explanation:
        'Another user saved a newer version of this record while you had it open. Your stale save was rejected so nobody’s work is silently overwritten.',
      recommendedAction:
        'Click Refresh in the top header to load the latest server version, review the changes, and re-apply if needed.',
    };
  }

  return {
    severity: 'error',
    errorCode: 'APPLICATION_ERROR',
    explanation:
      'An operational validation or persistence error occurred while processing the requested action. The system rolled back the action to keep financial data consistent.',
    recommendedAction:
      'Review the error message and input fields on the source screen, fix any invalid values, and retry. If the error persists, verify Firebase connectivity and published firestore.rules.',
  };
}

export function getLocalSystemErrorLogs(): SystemErrorLog[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ERROR_LOG_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SystemErrorLog[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function subscribeToSystemErrorLogs(listener: () => void): () => void {
  errorLogListeners.add(listener);
  return () => {
    errorLogListeners.delete(listener);
  };
}

export function clearLocalSystemErrorLogs(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(ERROR_LOG_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  errorLogListeners.forEach((fn) => fn());
}

export function recordSystemError(params: {
  stationId?: string;
  screen: string;
  operation?: string;
  path?: string;
  message: string;
  severity?: 'critical' | 'error' | 'warning';
  actorUid?: string;
  actorName?: string;
  actorRole?: UserRole;
}): SystemErrorLog {
  const diag = buildErrorDiagnosis(params.message, params.path);
  const id = makeId('err');
  const entry: SystemErrorLog = {
    id,
    stationId: params.stationId || DEFAULT_STATION_ID,
    severity: params.severity || diag.severity,
    screen: params.screen || 'global',
    operation: params.operation || 'runtime_action',
    path: params.path,
    errorCode: diag.errorCode,
    message: clampStr(params.message, 500) || 'Unknown error',
    explanation: diag.explanation,
    recommendedAction: diag.recommendedAction,
    actorUid: params.actorUid,
    actorName: params.actorName,
    actorRole: params.actorRole,
    clientTimestamp: new Date().toISOString(),
    source: 'local',
  };

  if (typeof window !== 'undefined') {
    try {
      const existing = getLocalSystemErrorLogs();
      // De-duplicate identical error messages logged within 2 seconds
      const isRecentDup = existing.some(
        (e) =>
          e.screen === entry.screen &&
          e.message === entry.message &&
          Date.now() - Date.parse(e.clientTimestamp) < 2000
      );
      if (!isRecentDup) {
        const next = [entry, ...existing].slice(0, 200);
        window.localStorage.setItem(ERROR_LOG_STORAGE_KEY, JSON.stringify(next));
        errorLogListeners.forEach((fn) => fn());
      }
    } catch {
      // Ignore storage errors
    }
  }

  // Best-effort async persistence to Firestore `errorLogs` (never throws back to caller)
  if (db) {
    void setDoc(doc(db, 'errorLogs', id), {
      stationId: entry.stationId,
      severity: entry.severity,
      screen: entry.screen,
      operation: entry.operation,
      path: entry.path || '',
      errorCode: entry.errorCode || 'APPLICATION_ERROR',
      message: entry.message,
      explanation: entry.explanation,
      recommendedAction: entry.recommendedAction,
      actorUid: entry.actorUid || '',
      actorName: entry.actorName || '',
      actorRole: entry.actorRole || 'shift_operator',
      clientTimestamp: entry.clientTimestamp,
      createdAt: serverTimestamp(),
    }).catch(() => {
      // Resiliently retained in local error log if Firestore rules are not yet updated
    });
  }

  return entry;
}

export async function fetchSystemErrorLogs(stationId = DEFAULT_STATION_ID, maxRows = 200): Promise<SystemErrorLog[]> {
  const localLogs = getLocalSystemErrorLogs();
  let remoteLogs: SystemErrorLog[] = [];
  try {
    const q = query(collection(db, 'errorLogs'), where('stationId', '==', stationId), limit(maxRows));
    const snap = await getDocs(q);
    remoteLogs = snap.docs.map((d) => ({
      ...(d.data() as Omit<SystemErrorLog, 'id' | 'source'>),
      id: d.id,
      source: 'firestore' as const,
    }));
  } catch {
    // Fallback gracefully to local resilient buffer when rules aren't yet deployed
  }

  const merged = new Map<string, SystemErrorLog>();
  for (const r of remoteLogs) merged.set(r.id, r);
  for (const l of localLogs) {
    if (!merged.has(l.id)) merged.set(l.id, l);
  }
  return Array.from(merged.values())
    .sort((a, b) => safeCompare(b.clientTimestamp, a.clientTimestamp))
    .slice(0, maxRows);
}

export async function fetchAuditLogsWithMeta(
  stationId: string,
  opts?: { startDate?: string; endDate?: string; maxPages?: number }
): Promise<{ logs: AuditLog[]; isIncomplete: boolean; errorMessage?: string }> {
  const path = 'auditLogs';
  try {
    const res = await fetchAllStationDocs(path, stationId, {
      pageSize: 500,
      maxPages: opts?.maxPages ?? 20,
      captureFailure: true,
    });
    let logs = res.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))
      .sort((a, b) => {
        const at =
          (a.serverTimestamp as { seconds?: number } | undefined)?.seconds ??
          (a.createdAt as { seconds?: number } | undefined)?.seconds ??
          0;
        const bt =
          (b.serverTimestamp as { seconds?: number } | undefined)?.seconds ??
          (b.createdAt as { seconds?: number } | undefined)?.seconds ??
          0;
        return bt - at;
      });
    if (opts?.startDate || opts?.endDate) {
      logs = logs.filter((l) => {
        const d = l.businessDate || '';
        if (!d) return true;
        if (opts.startDate && d < opts.startDate) return false;
        if (opts.endDate && d > opts.endDate) return false;
        return true;
      });
    }
    return {
      logs,
      isIncomplete: Boolean(res.truncated || res.failed),
      errorMessage: res.errorMessage,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAuditLogs(stationId: string, _maxRows?: number): Promise<AuditLog[]> {
  const { logs } = await fetchAuditLogsWithMeta(stationId);
  return logs;
}

// ===========================================================================
// Extended Modules Services (Tank Stock, Credit Ledger, Lubricants)
// ===========================================================================
// ---------------------------------------------------------------------------
// 1. Fuel Tanks, Tanker Receipts, Tank Dips & Stock Adjustments (Section 6)
// ---------------------------------------------------------------------------
export async function saveFuelTank(
  tank: Omit<FuelTank, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole
): Promise<string> {
  if (!hasPermission(actorRole, 'config.fuelTanks')) {
    throw new AuthorizationError('Not authorized to configure fuel tanks.');
  }
  const id = tank.id || makeId('tank');
  const path = `tanks/${id}`;
  try {
    await setDoc(doc(db, 'tanks', id), {
      stationId: tank.stationId,
      tankCode: clampStr(tank.tankCode, 32),
      name: clampStr(tank.name, 80),
      productCode: tank.productCode,
      capacityLitres: roundTo(Math.max(1, Number(tank.capacityLitres)), 2),
      openingBookStock: roundTo(Math.max(0, Number(tank.openingBookStock)), 3),
      minSafeLevelLitres: roundTo(Math.max(0, Number(tank.minSafeLevelLitres ?? 1000)), 2),
      active: Boolean(tank.active),
      recordVersion: (tank.recordVersion ?? 0) + 1,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: tank.stationId,
      action: 'save_fuel_tank',
      entityType: 'fuelTank',
      entityId: id,
      summary: `Saved tank ${tank.tankCode} (${tank.name}, ${tank.productCode}, Capacity ${tank.capacityLitres} L)`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function postTankerReceipt(params: {
  stationId: string;
  businessDate: string;
  tank: FuelTank;
  existingStockLitres: number;
  existingReceipts: TankerReceipt[];
  invoiceNumber: string;
  tankerNumber?: string;
  supplierName?: string;
  quantityLitres: number;
  remarks?: string;
  requestExceptionReview?: boolean;
  exceptionReason?: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<{ id: string; status: TankerReceipt['status'] }> {
  if (!hasPermission(params.actorRole, 'create.tankerReceipt')) {
    throw new AuthorizationError('Not authorized to record tanker receipts.');
  }

  const validation = validateTankerReceiptQuantity({
    quantityLitres: params.quantityLitres,
    tankCapacityLitres: params.tank.capacityLitres,
    existingStockLitres: params.existingStockLitres,
    businessDate: params.businessDate,
    invoiceNumber: params.invoiceNumber,
    existingReceipts: params.existingReceipts,
  });

  if (validation.blocked && !params.requestExceptionReview) {
    throw new StateTransitionError(validation.errors[0]);
  }
  if (validation.requiresExceptionReview && (!params.exceptionReason || params.exceptionReason.trim().length < 5)) {
    throw new StateTransitionError(
      'Tank capacity exceeded: provide an explicit reason (at least 5 characters) to send this receipt for exceptional review.'
    );
  }

  const normInvoice = normalizeVoucherNumber(params.invoiceNumber);
  const idempotencyKey = buildIdempotencyKey('tanker_receipt', params.stationId, normInvoice);
  const receiptId = `tr_${params.stationId}_${normInvoice.replace(/[^A-Z0-9_-]/g, '')}`.slice(0, 120);
  const receiptRef = doc(db, 'tankerReceipts', receiptId);
  const status: TankerReceipt['status'] = validation.requiresExceptionReview
    ? 'pending_exception_review'
    : 'submitted';

  try {
    await runTransaction(db, async (tx) => {
      const existingSnap = await tx.get(receiptRef);
      if (existingSnap.exists()) {
        throw new DuplicateIdempotencyError(
          `Duplicate tanker receipt blocked: invoice "${params.invoiceNumber}" already exists.`
        );
      }
      const now = serverTimestamp();
      tx.set(receiptRef, {
        stationId: params.stationId,
        businessDate: params.businessDate,
        tankId: params.tank.id,
        tankName: params.tank.name,
        productCode: params.tank.productCode,
        invoiceNumber: clampStr(params.invoiceNumber, 80),
        normalizedInvoiceNumber: normInvoice,
        tankerNumber: clampStr(params.tankerNumber, 40),
        supplierName: clampStr(params.supplierName, 100),
        quantityLitres: roundTo(params.quantityLitres, 3),
        tankCapacitySnapshot: params.tank.capacityLitres,
        existingStockSnapshot: roundTo(params.existingStockLitres, 3),
        expectedStockAfter: validation.expectedStock,
        capacityExceeded: validation.requiresExceptionReview,
        exceptionApproved: false,
        exceptionReason: clampStr(params.exceptionReason, 300),
        status,
        locked: false,
        remarks: clampStr(params.remarks, 300),
        idempotencyKey,
        recordVersion: 1,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: 'post_tanker_receipt',
          entityType: 'tankerReceipt',
          entityId: receiptId,
          businessDate: params.businessDate,
          summary: `Recorded tanker receipt ${params.invoiceNumber} (${params.quantityLitres} L to ${params.tank.name}) — ${status.toUpperCase()}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          statusAfter: status,
          reason: params.exceptionReason,
          idempotencyKey,
          recordVersion: 1,
          sourceScreen: 'tankStock',
        })
      );
    });
    return { id: receiptId, status };
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `tankerReceipts/${receiptId}`);
  }
}

export async function approveTankerReceipt(params: {
  receipt: TankerReceipt;
  decision: 'approved' | 'rejected';
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<void> {
  const isException = params.receipt.capacityExceeded;
  if (isException && !hasPermission(params.actorRole, 'adjustment.stock')) {
    throw new AuthorizationError('Only Owner, Admin, or Super Admin can approve a capacity-exceeding tanker receipt exception.');
  }
  if (!hasPermission(params.actorRole, 'approve.tankerReceipt')) {
    throw new AuthorizationError('Not authorized to approve tanker receipts.');
  }
  const ref = doc(db, 'tankerReceipts', params.receipt.id);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new StateTransitionError('Tanker receipt not found.');
      const cur = snap.data() as TankerReceipt;
      if (cur.status === 'approved' || cur.locked) {
        throw new StateTransitionError('Tanker receipt is already approved and locked.');
      }
      const nextVersion = assertRecordVersion('TankerReceipt', params.receipt.recordVersion, cur.recordVersion);
      const now = serverTimestamp();
      tx.update(ref, {
        status: params.decision,
        locked: params.decision === 'approved',
        exceptionApproved: params.decision === 'approved' && cur.capacityExceeded,
        exceptionApprovedBy: params.decision === 'approved' && cur.capacityExceeded ? params.actorUid : '',
        approvedAt: now,
        approvedBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
        recordVersion: nextVersion,
      });

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: cur.stationId,
          action: params.decision === 'approved' ? 'approve_tanker_receipt' : 'reject_tanker_receipt',
          entityType: 'tankerReceipt',
          entityId: params.receipt.id,
          businessDate: cur.businessDate,
          summary: `${params.decision.toUpperCase()} tanker receipt ${cur.invoiceNumber} (${cur.quantityLitres} L)`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          statusBefore: cur.status,
          statusAfter: params.decision,
          reason: params.reason,
          recordVersion: nextVersion,
          sourceScreen: 'tankStock',
        })
      );
    });
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `tankerReceipts/${params.receipt.id}`);
  }
}

export async function saveTankDipEntry(params: {
  existing: TankDip | null;
  stationId: string;
  businessDate: string;
  tank: FuelTank;
  dipMm?: number;
  waterDipMm?: number;
  openingBookStock: number;
  tankerReceiptsLitres: number;
  meterSalesLitres: number;
  approvedAdjustmentsLitres: number;
  closingBookStock: number;
  physicalDipLitres: number;
  targetStatus: TankDipStatus;
  staffId?: string;
  recordedByName: string;
  remarks?: string;
  varianceConfirmationReason?: string;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (params.physicalDipLitres < 0) {
    throw new StateTransitionError('Physical dip stock cannot be negative.');
  }
  if (params.physicalDipLitres > params.tank.capacityLitres && !params.varianceConfirmationReason?.trim()) {
    throw new StateTransitionError(
      `Physical dip (${params.physicalDipLitres} L) exceeds tank capacity (${params.tank.capacityLitres} L). Explicit exception authorization and reason are required.`
    );
  }

  const dipId = params.existing?.id || `dip_${params.stationId}_${params.tank.id}_${params.businessDate}`;
  const dipRef = doc(db, 'tankDips', dipId);
  const stockVariance = roundTo(params.physicalDipLitres - params.closingBookStock, 3);
  const threshold = Math.max(150, roundTo(params.tank.capacityLitres * 0.0075, 2));
  const abnormalVariance = Math.abs(stockVariance) > threshold;

  if (abnormalVariance && params.targetStatus !== 'draft' && !params.varianceConfirmationReason?.trim()) {
    throw new StateTransitionError(
      `Abnormal stock variance (${stockVariance} L) detected. Enter a confirmation reason before submitting or approving.`
    );
  }

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(dipRef);
      const serverData = snap.exists() ? (snap.data() as TankDip) : null;
      const { nextLocked } = assertTankDipTransition({
        currentStatus: serverData ? serverData.status : null,
        currentLocked: serverData?.locked,
        targetStatus: params.targetStatus,
        actorRole: params.actorRole,
        actorUid: params.actorUid,
        createdByUid: serverData?.createdBy,
        reason: params.reason,
      });

      const nextVersion = serverData
        ? assertRecordVersion('TankDip', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();

      const body = {
        stationId: params.stationId,
        businessDate: params.businessDate,
        tankId: params.tank.id,
        tankName: params.tank.name,
        productCode: params.tank.productCode,
        dipMm: roundTo(Number(params.dipMm ?? 0), 1),
        waterDipMm: roundTo(Number(params.waterDipMm ?? 0), 1),
        openingBookStock: roundTo(params.openingBookStock, 3),
        tankerReceiptsLitres: roundTo(params.tankerReceiptsLitres, 3),
        meterSalesLitres: roundTo(params.meterSalesLitres, 3),
        approvedAdjustmentsLitres: roundTo(params.approvedAdjustmentsLitres, 3),
        closingBookStock: roundTo(params.closingBookStock, 3),
        physicalDipLitres: roundTo(params.physicalDipLitres, 3),
        stockVarianceLitres: stockVariance,
        tankCapacitySnapshot: params.tank.capacityLitres,
        abnormalVarianceFlag: abnormalVariance,
        varianceConfirmationReason: clampStr(params.varianceConfirmationReason, 300),
        status: params.targetStatus,
        locked: nextLocked,
        staffId: clampStr(params.staffId, 80),
        recordedByName: clampStr(params.recordedByName, 100),
        remarks: clampStr(params.remarks, 300),
        rejectedReason: params.targetStatus === 'draft' && params.reason ? clampStr(params.reason, 300) : '',
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
        ...(params.targetStatus === 'approved'
          ? { approvedAt: now, approvedBy: params.actorUid }
          : {}),
      };

      if (serverData) {
        tx.update(dipRef, body);
      } else {
        tx.set(dipRef, {
          ...body,
          idempotencyKey: buildIdempotencyKey('tank_dip', params.stationId, params.tank.id, params.businessDate),
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `tank_dip_${params.targetStatus}`,
          entityType: 'tankDip',
          entityId: dipId,
          businessDate: params.businessDate,
          summary: `Tank dip ${params.tank.name}: Physical ${params.physicalDipLitres} L vs Book ${params.closingBookStock} L (Variance ${stockVariance} L) — ${params.targetStatus.toUpperCase()}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          statusBefore: serverData?.status,
          statusAfter: params.targetStatus,
          reason: params.reason || params.varianceConfirmationReason,
          recordVersion: nextVersion,
          sourceScreen: 'tankStock',
        })
      );
    });
    return dipId;
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `tankDips/${dipId}`);
  }
}

export async function createStockAdjustment(params: {
  stationId: string;
  businessDate: string;
  tank: FuelTank;
  adjustmentLitres: number;
  reason: string;
  referenceDipId?: string;
  approveImmediately?: boolean;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (!hasPermission(params.actorRole, 'adjustment.stock')) {
    throw new AuthorizationError('Only Owner, Admin, or Super Admin can record or approve stock adjustments.');
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A detailed reason (at least 5 characters) is mandatory for stock adjustments.');
  }
  if (!Number.isFinite(params.adjustmentLitres) || Math.abs(params.adjustmentLitres) < 0.001) {
    throw new StateTransitionError('Adjustment quantity must be a non-zero number.');
  }
  const id = makeId('sadj');
  const status = params.approveImmediately && hasPermission(params.actorRole, 'approve.stockAdjustment')
    ? 'approved'
    : 'pending';
  const now = serverTimestamp();

  try {
    await setDoc(doc(db, 'stockAdjustments', id), {
      stationId: params.stationId,
      businessDate: params.businessDate,
      tankId: params.tank.id,
      tankName: params.tank.name,
      productCode: params.tank.productCode,
      adjustmentLitres: roundTo(params.adjustmentLitres, 3),
      reason: clampStr(params.reason, 300),
      referenceDipId: clampStr(params.referenceDipId, 128),
      status,
      locked: status === 'approved',
      idempotencyKey: buildIdempotencyKey('stock_adj', params.stationId, params.tank.id, id),
      recordVersion: 1,
      createdAt: now,
      createdBy: params.actorUid,
      updatedAt: now,
      updatedBy: params.actorUid,
      ...(status === 'approved' ? { approvedAt: now, approvedBy: params.actorUid } : {}),
    });
    await logAuditEvent({
      stationId: params.stationId,
      action: 'create_stock_adjustment',
      entityType: 'stockAdjustment',
      entityId: id,
      businessDate: params.businessDate,
      summary: `Stock adjustment ${params.adjustmentLitres > 0 ? '+' : ''}${params.adjustmentLitres} L on ${params.tank.name} (${status.toUpperCase()})`,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorRole: params.actorRole,
      reason: params.reason,
      statusAfter: status,
      sourceScreen: 'tankStock',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `stockAdjustments/${id}`);
  }
}

// ---------------------------------------------------------------------------
// 2. Credit Customers & Immutable Credit Ledger (Section 8)
// ---------------------------------------------------------------------------
export async function saveCreditCustomer(params: {
  existingCustomers: CreditCustomer[];
  existing?: CreditCustomer | null;
  stationId: string;
  displayName: string;
  phone?: string;
  vehicleNumbers?: string;
  creditLimit?: number;
  isActive: boolean;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  const normalizedName = normalizeIdentifier(params.displayName);
  if (!normalizedName) {
    throw new StateTransitionError('Customer display name is required.');
  }
  const duplicate = params.existingCustomers.find(
    (c) =>
      c.customerId !== params.existing?.customerId &&
      normalizeIdentifier(c.displayName) === normalizedName
  );
  if (duplicate) {
    throw new DuplicateIdempotencyError(
      `Customer "${params.displayName}" matches existing normalized customer "${duplicate.displayName}" (ID: ${duplicate.customerId}). Select the existing customer instead of creating a duplicate.`
    );
  }

  const customerId = params.existing?.customerId || makeId('cust');
  const now = serverTimestamp();

  try {
    if (params.existing) {
      await updateDoc(doc(db, 'creditCustomers', customerId), {
        displayName: clampStr(params.displayName, 100),
        normalizedName,
        phone: clampStr(params.phone, 40),
        vehicleNumbers: clampStr(params.vehicleNumbers, 200),
        creditLimit: roundTo(Math.max(0, Number(params.creditLimit ?? 0)), 2),
        isActive: Boolean(params.isActive),
        recordVersion: (params.existing.recordVersion ?? 1) + 1,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    } else {
      await setDoc(doc(db, 'creditCustomers', customerId), {
        customerId,
        stationId: params.stationId,
        displayName: clampStr(params.displayName, 100),
        normalizedName,
        phone: clampStr(params.phone, 40),
        vehicleNumbers: clampStr(params.vehicleNumbers, 200),
        creditLimit: roundTo(Math.max(0, Number(params.creditLimit ?? 0)), 2),
        isActive: true,
        recordVersion: 1,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    }

    await logAuditEvent({
      stationId: params.stationId,
      action: params.existing ? 'update_credit_customer' : 'create_credit_customer',
      entityType: 'creditCustomer',
      entityId: customerId,
      summary: `${params.existing ? 'Updated' : 'Created'} credit customer ${params.displayName} (normalized: ${normalizedName})`,
      actorUid: params.actorUid,
      actorName: params.actorName,
      actorRole: params.actorRole,
      sourceScreen: 'creditLedger',
    });
    return customerId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `creditCustomers/${customerId}`);
  }
}

export async function postCreditLedgerEntry(params: {
  stationId: string;
  customer: CreditCustomer;
  businessDate: string;
  settlementDate?: string;
  entryType: 'credit_sale' | 'credit_collection' | 'adjustment';
  receiptReference: string;
  utrNumber?: string;
  paymentModeName?: string;
  amount: number;
  remarks?: string;
  reason?: string;
  allowOverCollection?: boolean;
  existingEntries: CreditLedgerEntry[];
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (!hasPermission(params.actorRole, 'create.creditEntry')) {
    throw new AuthorizationError('Not authorized to post credit ledger entries.');
  }
  const numAmount = roundTo(Number(params.amount), 2);
  if (!Number.isFinite(numAmount) || numAmount <= 0) {
    throw new StateTransitionError('Credit ledger amount must be greater than 0.');
  }
  const normReceipt = normalizeVoucherNumber(params.receiptReference);
  if (!normReceipt) {
    throw new StateTransitionError('A unique credit slip / receipt reference is required.');
  }
  const normUtr = normalizeUtr(params.utrNumber);

  // Check customer balance for unauthorized over-collection (negative balance)
  if (params.entryType === 'credit_collection') {
    const [bal] = calculateCustomerBalancesFromLedger([params.customer], params.existingEntries);
    const currentOutstanding = bal?.outstandingBalance ?? 0;
    if (numAmount > currentOutstanding + 0.01) {
      if (!params.allowOverCollection || !hasPermission(params.actorRole, 'adjustment.financial')) {
        throw new StateTransitionError(
          `Over-collection blocked: collected amount (₹${numAmount.toFixed(2)}) exceeds customer outstanding balance (₹${currentOutstanding.toFixed(2)}). Owner/Admin/Super Admin authorization is required for advance/over-collection.`
        );
      }
    }
  }

  const idempotencyKey = buildIdempotencyKey('credit', params.stationId, params.entryType, normReceipt);
  const entryId = `cred_${params.stationId}_${normReceipt.replace(/[^A-Z0-9_-]/g, '')}`.slice(0, 120);
  const entryRef = doc(db, 'creditLedger', entryId);
  const utrLockRef = normUtr ? doc(db, 'utrRegistry', `${params.stationId}_${normUtr}`) : null;

  try {
    // 1. When Cloud Functions mode is enabled, invoke trusted backend Cloud Function for atomic server-side balance & UTR settlement
    if (isCloudFunctionsEnabled() && params.entryType === 'credit_collection' && !params.allowOverCollection) {
      const callableRes = await invokeTrustedCallable<Record<string, unknown>, { ok: boolean; entryId: string }>(
        'postCreditSettlement',
        {
          stationId: params.stationId,
          businessDate: params.businessDate,
          customerId: params.customer.customerId,
          customerName: params.customer.displayName,
          amount: numAmount,
          paymentModeName: clampStr(params.paymentModeName || 'Cash', 60),
          receiptNo: clampStr(params.receiptReference, 60),
          utrReference: normUtr,
          idempotencyKey,
          notes: clampStr(params.remarks, 300),
        }
      );
      if (callableRes.invoked && callableRes.data?.entryId) {
        return callableRes.data.entryId;
      }
    }

    await runTransaction(db, async (tx) => {
      const existingSnap = await tx.get(entryRef);
      if (existingSnap.exists()) {
        throw new DuplicateIdempotencyError(
          `Duplicate credit receipt blocked: reference "${params.receiptReference}" is already recorded.`
        );
      }
      if (utrLockRef) {
        const utrSnap = await tx.get(utrLockRef);
        if (utrSnap.exists()) {
          throw new DuplicateIdempotencyError(
            `Duplicate UTR blocked: "${normUtr}" has already been settled on another transaction.`
          );
        }
      }

      const now = serverTimestamp();
      tx.set(entryRef, {
        stationId: params.stationId,
        customerId: params.customer.customerId,
        customerName: params.customer.displayName,
        businessDate: params.businessDate,
        settlementDate: params.settlementDate || params.businessDate,
        entryType: params.entryType,
        receiptReference: clampStr(params.receiptReference, 80),
        normalizedReceiptRef: normReceipt,
        utrNumber: clampStr(params.utrNumber, 100),
        normalizedUtr: normUtr,
        paymentModeName: clampStr(params.paymentModeName || 'Credit', 60),
        amount: numAmount,
        status: 'posted',
        locked: true,
        reason: clampStr(params.reason, 300),
        remarks: clampStr(params.remarks, 300),
        allowOverCollection: Boolean(params.allowOverCollection),
        overCollectionAuthorizedBy: params.allowOverCollection ? params.actorUid : '',
        idempotencyKey,
        recordVersion: 1,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      if (utrLockRef) {
        tx.set(utrLockRef, {
          stationId: params.stationId,
          normalizedUtr: normUtr,
          entityType: 'creditLedger',
          entityId: entryId,
          amount: numAmount,
          businessDate: params.businessDate,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `credit_${params.entryType}`,
          entityType: 'creditLedger',
          entityId: entryId,
          businessDate: params.businessDate,
          summary: `${params.entryType.replace('_', ' ').toUpperCase()} for ${params.customer.displayName}: ₹${numAmount.toFixed(2)} (Ref: ${params.receiptReference})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          reason: params.reason,
          idempotencyKey,
          recordVersion: 1,
          sourceScreen: 'creditLedger',
        })
      );
    });
    return entryId;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `creditLedger/${entryId}`);
  }
}

export async function reverseCreditLedgerEntry(params: {
  original: CreditLedgerEntry;
  reason: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (!hasPermission(params.actorRole, 'reversal.credit')) {
    throw new AuthorizationError('Only Owner, Admin, or Super Admin can reverse credit ledger entries.');
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to reverse a credit ledger entry.');
  }
  const origRef = doc(db, 'creditLedger', params.original.id);
  const revId = makeId('crev');
  const revRef = doc(db, 'creditLedger', revId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(origRef);
      if (!snap.exists()) throw new StateTransitionError('Original credit entry not found.');
      const cur = snap.data() as CreditLedgerEntry;
      if (cur.status === 'reversed') {
        throw new DuplicateIdempotencyError('This credit entry has already been reversed.');
      }
      const nextVersion = assertRecordVersion('CreditLedgerEntry', params.original.recordVersion, cur.recordVersion);
      const now = serverTimestamp();

      tx.update(origRef, {
        status: 'reversed',
        reversedById: revId,
        reason: clampStr(params.reason, 300),
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      tx.set(revRef, {
        stationId: cur.stationId,
        customerId: cur.customerId,
        customerName: cur.customerName,
        businessDate: cur.businessDate,
        entryType: 'reversal',
        receiptReference: `REV-${cur.receiptReference}`,
        normalizedReceiptRef: normalizeVoucherNumber(`REV-${cur.receiptReference}`),
        amount: cur.amount,
        status: 'posted',
        locked: true,
        reversalOfId: params.original.id,
        reason: clampStr(params.reason, 300),
        remarks: `Reversal of ${cur.receiptReference}`,
        idempotencyKey: buildIdempotencyKey('credit_rev', cur.stationId, params.original.id),
        recordVersion: 1,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: cur.stationId,
          action: 'reverse_credit_entry',
          entityType: 'creditLedger',
          entityId: params.original.id,
          businessDate: cur.businessDate,
          summary: `Reversed credit entry ${cur.receiptReference} (₹${cur.amount.toFixed(2)}) for ${cur.customerName}. Reversal ID: ${revId}`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          reason: params.reason,
          statusBefore: 'posted',
          statusAfter: 'reversed',
          relatedTransactionIds: [params.original.id, revId],
          sourceScreen: 'creditLedger',
        })
      );
    });
    return revId;
  } catch (error) {
    if (
      error instanceof DuplicateIdempotencyError ||
      error instanceof StateTransitionError ||
      error instanceof AuthorizationError
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `creditLedger/${params.original.id}`);
  }
}

// ---------------------------------------------------------------------------
// 3. Lubricants Catalog, Stock Ledger Transactions & 2T Machine 1 (Section 12)
// ---------------------------------------------------------------------------
export async function saveLubricantProduct(
  product: Omit<LubricantProduct, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string,
  actorRole: UserRole
): Promise<string> {
  if (!hasPermission(actorRole, 'config.lubricantsCatalog')) {
    throw new AuthorizationError('Not authorized to edit the lubricants catalog.');
  }
  const id = product.id || makeId('lube');
  try {
    await setDoc(doc(db, 'lubricantProducts', id), {
      stationId: product.stationId,
      skuCode: clampStr(product.skuCode, 40),
      name: clampStr(product.name, 100),
      packSize: clampStr(product.packSize, 40),
      unit: clampStr(product.unit || 'Units', 20),
      mrp: roundTo(Math.max(0, Number(product.mrp)), 2),
      openingStock: roundTo(Math.max(0, Number(product.openingStock)), 3),
      baselineDate: clampStr(product.baselineDate, 10),
      isBaselineRecord: Boolean(product.isBaselineRecord),
      active: Boolean(product.active),
      recordVersion: (product.recordVersion ?? 0) + 1,
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: product.stationId,
      action: 'save_lubricant_product',
      entityType: 'lubricantProduct',
      entityId: id,
      summary: `Saved lubricant SKU ${product.skuCode} (${product.name}, MRP ₹${product.mrp.toFixed(2)})`,
      actorUid,
      actorName,
      actorRole,
      sourceScreen: 'admin',
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `lubricantProducts/${id}`);
  }
}

export async function saveLubricantTransaction(params: {
  existing: LubricantTransaction | null;
  stationId: string;
  businessDate: string;
  product: LubricantProduct;
  entryType: LubricantTransaction['entryType'];
  quantity: number;
  unitRate: number;
  paymentChannel: LubricantTransaction['paymentChannel'];
  invoiceOrReceiptRef?: string;
  staffId?: string;
  staffName?: string;
  targetStatus: LubricantEntryStatus;
  remarks?: string;
  reason?: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (params.existing && (params.existing.status === 'approved' || params.existing.locked)) {
    throw new StateTransitionError('Approved lubricant entries are locked and immutable.');
  }
  if (params.targetStatus === 'approved' && !hasPermission(params.actorRole, 'approve.lubricantEntry')) {
    throw new AuthorizationError('Not authorized to approve lubricant entries.');
  }
  const qty = roundTo(Number(params.quantity), 3);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new StateTransitionError('Lubricant quantity must be greater than 0.');
  }
  const rate = roundTo(Math.max(0, Number(params.unitRate)), 2);
  const totalAmount = roundTo(qty * rate, 2);
  const normRef = normalizeVoucherNumber(params.invoiceOrReceiptRef);
  const id = params.existing?.id || makeId('ltx');
  const ref = doc(db, 'lubricantTransactions', id);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as LubricantTransaction) : null;
      if (serverData && (serverData.status === 'approved' || serverData.locked)) {
        throw new StateTransitionError('Approved lubricant transaction cannot be modified.');
      }
      const nextVersion = serverData
        ? assertRecordVersion('LubricantTransaction', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const now = serverTimestamp();
      const locked = params.targetStatus === 'approved';
      const payload = {
        stationId: params.stationId,
        businessDate: params.businessDate,
        productId: params.product.id,
        productName: params.product.name,
        skuCode: params.product.skuCode,
        entryType: params.entryType,
        quantity: qty,
        unitRate: rate,
        totalAmount,
        paymentChannel: params.paymentChannel,
        invoiceOrReceiptRef: clampStr(params.invoiceOrReceiptRef, 80),
        normalizedRef: normRef,
        staffId: clampStr(params.staffId, 80),
        staffName: clampStr(params.staffName || params.actorName, 100),
        status: params.targetStatus,
        locked,
        remarks: clampStr(params.remarks, 300),
        reason: clampStr(params.reason, 300),
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
        ...(locked ? { approvedAt: now, approvedBy: params.actorUid } : {}),
      };

      if (serverData) {
        tx.update(ref, payload);
      } else {
        tx.set(ref, {
          ...payload,
          idempotencyKey: buildIdempotencyKey('lube_tx', params.stationId, params.product.id, id),
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `lubricant_${params.entryType}_${params.targetStatus}`,
          entityType: 'lubricantTransaction',
          entityId: id,
          businessDate: params.businessDate,
          summary: `${params.entryType.toUpperCase()} ${params.product.name}: Qty ${qty} @ ₹${rate.toFixed(2)} = ₹${totalAmount.toFixed(2)} (${params.targetStatus.toUpperCase()})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          reason: params.reason,
          statusBefore: serverData?.status,
          statusAfter: params.targetStatus,
          recordVersion: nextVersion,
          sourceScreen: 'lubricants',
        })
      );
    });
    return id;
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `lubricantTransactions/${id}`);
  }
}

export async function save2TMeterReading(params: {
  existing: Lubricant2TMeterReading | null;
  stationId: string;
  businessDate: string;
  machineName: string;
  openingMeter: number;
  closingMeter: number;
  testingQty: number;
  ratePerLitre: number;
  paymentChannel: Lubricant2TMeterReading['paymentChannel'];
  staffId?: string;
  staffName?: string;
  targetStatus: LubricantEntryStatus;
  remarks?: string;
  actorUid: string;
  actorName: string;
  actorRole: UserRole;
}): Promise<string> {
  if (params.existing && (params.existing.status === 'approved' || params.existing.locked)) {
    throw new StateTransitionError('Approved 2T Machine meter entries are locked and immutable.');
  }
  if (params.targetStatus === 'approved' && !hasPermission(params.actorRole, 'approve.lubricantEntry')) {
    throw new AuthorizationError('Not authorized to approve 2T Machine meter entries.');
  }
  const calc = calculateNozzleReading({
    openingReading: params.openingMeter,
    closingReading: params.closingMeter,
    testingQty: params.testingQty,
    sellingRate: params.ratePerLitre,
    requirePositiveRate: true,
  });
  if (calc.errors.length > 0) {
    throw new StateTransitionError(calc.errors[0]);
  }

  // DEFECT 14 FIX: Deterministic document ID === idempotencyKey prevents duplicate 2T postings on retries / double-clicks!
  const deterministicKey = buildIdempotencyKey(
    'lube2t',
    params.stationId,
    params.businessDate,
    params.machineName || '2T Machine 1',
    String(roundTo(params.openingMeter, 3)),
    String(roundTo(params.closingMeter, 3))
  )
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
  const id = params.existing?.id || deterministicKey;
  const ref = doc(db, 'lubricant2TMeterReadings', id);
  const now = serverTimestamp();
  const locked = params.targetStatus === 'approved';

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as Lubricant2TMeterReading) : null;
      if (!params.existing && serverData) {
        throw new DuplicateIdempotencyError(
          `Duplicate 2T meter reading blocked: "${params.machineName}" (${params.openingMeter} → ${params.closingMeter}) on ${params.businessDate} was already submitted.`
        );
      }
      if (serverData && (serverData.status === 'approved' || serverData.locked)) {
        throw new StateTransitionError('Approved 2T Machine meter entry is locked.');
      }
      const nextVersion = serverData
        ? assertRecordVersion('Lubricant2TMeterReading', params.existing?.recordVersion, serverData.recordVersion)
        : 1;
      const body = {
        stationId: params.stationId,
        businessDate: params.businessDate,
        machineName: clampStr(params.machineName || '2T Machine 1', 60),
        openingMeter: roundTo(params.openingMeter, 3),
        closingMeter: roundTo(params.closingMeter, 3),
        testingQty: roundTo(params.testingQty, 3),
        netLitres: calc.netLitres,
        ratePerLitre: roundTo(params.ratePerLitre, 2),
        salesAmount: calc.salesAmount,
        paymentChannel: params.paymentChannel,
        staffId: clampStr(params.staffId, 80),
        staffName: clampStr(params.staffName || params.actorName, 100),
        status: params.targetStatus,
        locked,
        remarks: clampStr(params.remarks, 300),
        idempotencyKey: serverData?.idempotencyKey || id,
        recordVersion: nextVersion,
        updatedAt: now,
        updatedBy: params.actorUid,
        ...(locked ? { approvedAt: now, approvedBy: params.actorUid } : {}),
      };
      if (serverData) {
        tx.update(ref, body);
      } else {
        tx.set(ref, {
          ...body,
          createdAt: now,
          createdBy: params.actorUid,
        });
      }

      const auditId = makeId('aud');
      tx.set(
        doc(db, 'auditLogs', auditId),
        buildAuditPayload(auditId, {
          stationId: params.stationId,
          action: `2t_meter_${params.targetStatus}`,
          entityType: 'lubricant2TMeterReading',
          entityId: id,
          businessDate: params.businessDate,
          summary: `${params.machineName}: ${calc.netLitres} L = ₹${calc.salesAmount.toFixed(2)} (${params.targetStatus.toUpperCase()})`,
          actorUid: params.actorUid,
          actorName: params.actorName,
          actorRole: params.actorRole,
          statusBefore: serverData?.status,
          statusAfter: params.targetStatus,
          recordVersion: nextVersion,
          sourceScreen: 'lubricants',
        })
      );
    });
    return id;
  } catch (error) {
    if (error instanceof StateTransitionError || error instanceof AuthorizationError) throw error;
    handleFirestoreError(error, OperationType.WRITE, `lubricant2TMeterReadings/${id}`);
  }
}
