import {
  canApproveSubmittedRecord,
  canAssignRole,
  hasPermission,
} from '../security/rbac';
import type {
  DailyClosingStatus,
  DenominationStatus,
  ExpenseStatus,
  RetailStatus,
  SettlementStatus,
  TankDipStatus,
  UserRole,
} from '../types/models';

export class ConcurrencyConflictError extends Error {
  readonly code = 'CONCURRENCY_CONFLICT';
  readonly expectedVersion: number;
  readonly actualVersion: number;
  constructor(entity: string, expectedVersion: number, actualVersion: number) {
    super(
      `Concurrency conflict on ${entity}: your copy is version ${expectedVersion}, but server version is ${actualVersion}. Reload and review the latest changes before saving.`
    );
    this.name = 'ConcurrencyConflictError';
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export class AuthorizationError extends Error {
  readonly code = 'PERMISSION_DENIED';
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class StateTransitionError extends Error {
  readonly code = 'INVALID_STATE_TRANSITION';
  constructor(message: string) {
    super(message);
    this.name = 'StateTransitionError';
  }
}

export class DuplicateIdempotencyError extends Error {
  readonly code = 'DUPLICATE_OPERATION';
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateIdempotencyError';
  }
}

export function assertRecordVersion(
  entityLabel: string,
  expectedVersion: number | undefined,
  serverVersion: number | undefined
): number {
  const actual = typeof serverVersion === 'number' ? serverVersion : 1;
  if (typeof expectedVersion === 'number' && expectedVersion !== actual) {
    throw new ConcurrencyConflictError(entityLabel, expectedVersion, actual);
  }
  return actual + 1;
}

export function assertRetailTransition(params: {
  currentStatus: RetailStatus | null;
  currentLocked?: boolean;
  targetStatus: RetailStatus;
  actorRole: UserRole;
  actorUid: string;
  createdByUid?: string;
  reason?: string;
  isReturnForCorrection?: boolean;
  isExceptionalUnlock?: boolean;
}): { nextLocked: boolean } {
  const { currentStatus, currentLocked, targetStatus, actorRole, actorUid, createdByUid } = params;
  const locked = currentLocked === true || currentStatus === 'approved';

  // Creation
  if (currentStatus === null) {
    if (targetStatus === 'approved') {
      throw new StateTransitionError('New retail shifts cannot be created directly as APPROVED. Save as DRAFT or SUBMITTED first.');
    }
    if (!hasPermission(actorRole, 'create.retailShift')) {
      throw new AuthorizationError('You do not have permission to create retail shift entries.');
    }
    return { nextLocked: false };
  }

  // Exceptional Unlock from APPROVED -> DRAFT
  if (locked) {
    if (params.isExceptionalUnlock && targetStatus === 'draft') {
      if (!hasPermission(actorRole, 'unlock.approvedRecord')) {
        throw new AuthorizationError('Only authorized Owner or Super Admin can perform an exceptional unlock.');
      }
      if (!params.reason || params.reason.trim().length < 5) {
        throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to unlock an approved shift.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError(
      'This retail shift is APPROVED and hard-locked. Direct edits are rejected; use an authorized unlock or adjustment workflow.'
    );
  }

  if (currentStatus === 'draft') {
    if (targetStatus === 'draft') {
      if (!hasPermission(actorRole, 'edit.draftRecords')) {
        throw new AuthorizationError('Permission denied to edit draft shifts.');
      }
      return { nextLocked: false };
    }
    if (targetStatus === 'submitted') {
      if (!hasPermission(actorRole, 'submit.retailShift')) {
        throw new AuthorizationError('Permission denied to submit shift for review.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError('Draft shifts must be SUBMITTED before they can be APPROVED.');
  }

  if (currentStatus === 'submitted') {
    if (targetStatus === 'approved') {
      if (!canApproveSubmittedRecord(actorRole, actorUid, createdByUid, 'approve.retailShift')) {
        throw new AuthorizationError(
          'Approval denied: Shift Operators cannot approve records, and supervisors cannot self-approve their own submission.'
        );
      }
      return { nextLocked: true };
    }
    if (targetStatus === 'draft' && params.isReturnForCorrection) {
      if (!hasPermission(actorRole, 'return.forCorrection')) {
        throw new AuthorizationError('Only Supervisor/Manager, Owner, Admin, or Super Admin can return a shift for correction.');
      }
      if (!params.reason || params.reason.trim().length < 3) {
        throw new StateTransitionError('A mandatory reason is required when returning a submitted shift for correction.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError(
      'Submitted shifts cannot be directly edited. Return for correction with a reason or approve.'
    );
  }

  throw new StateTransitionError(`Unsupported retail transition: ${String(currentStatus)} -> ${String(targetStatus)}`);
}

export function assertTankDipTransition(params: {
  currentStatus: TankDipStatus | null;
  currentLocked?: boolean;
  targetStatus: TankDipStatus;
  actorRole: UserRole;
  actorUid: string;
  createdByUid?: string;
  reason?: string;
}): { nextLocked: boolean } {
  const locked = params.currentLocked === true || params.currentStatus === 'approved';
  if (locked) {
    throw new StateTransitionError('Approved tank dips are immutable. Create a separate approved Stock Adjustment instead.');
  }
  if (params.currentStatus === null) {
    if (params.targetStatus === 'approved') {
      throw new StateTransitionError('Tank dips must be saved as DRAFT or SUBMITTED before approval.');
    }
    return { nextLocked: false };
  }
  if (params.currentStatus === 'draft') {
    if (params.targetStatus === 'draft' || params.targetStatus === 'submitted') {
      return { nextLocked: false };
    }
    throw new StateTransitionError('Draft tank dips must be SUBMITTED before APPROVED.');
  }
  if (params.currentStatus === 'submitted') {
    if (params.targetStatus === 'approved') {
      if (!canApproveSubmittedRecord(params.actorRole, params.actorUid, params.createdByUid, 'approve.tankDip')) {
        throw new AuthorizationError('Not authorized to approve this tank dip.');
      }
      return { nextLocked: true };
    }
    if (params.targetStatus === 'draft') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted tank dip requires supervisor permission and a mandatory reason.');
      }
      return { nextLocked: false };
    }
  }
  throw new StateTransitionError(`Invalid tank dip transition: ${params.currentStatus} -> ${params.targetStatus}`);
}

export function assertSettlementTransition(params: {
  currentStatus: SettlementStatus;
  targetStatus: SettlementStatus;
  actorRole: UserRole;
  utr?: string;
  reason?: string;
}): void {
  const { currentStatus, targetStatus, actorRole } = params;
  if (currentStatus === 'reversed') {
    throw new StateTransitionError('Reversed payment records are immutable.');
  }
  if (currentStatus === 'settled') {
    if (targetStatus === 'settled') {
      throw new DuplicateIdempotencyError('This payment is already settled and cannot be settled twice.');
    }
    if (targetStatus === 'reversed') {
      if (!hasPermission(actorRole, 'reversal.payment')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can reverse a settled payment.');
      }
      if (!params.reason?.trim()) {
        throw new StateTransitionError('A mandatory reason is required to reverse a payment.');
      }
      return;
    }
    throw new StateTransitionError(`Cannot transition SETTLED payment to ${targetStatus}.`);
  }
  if (currentStatus === 'pending') {
    if (targetStatus === 'submitted') return;
    if (targetStatus === 'settled') {
      if (!hasPermission(actorRole, 'approve.settlement')) {
        throw new AuthorizationError('Settlement requires Supervisor/Manager, Owner, Admin, or Super Admin sign-off.');
      }
      if (!params.utr?.trim()) {
        throw new StateTransitionError('Bank settlement reference / UTR is required to mark a digital payment as SETTLED.');
      }
      return;
    }
    if (targetStatus === 'rejected') {
      if (!hasPermission(actorRole, 'approve.settlement') || !params.reason?.trim()) {
        throw new StateTransitionError('Rejecting a payment requires supervisor authorization and a reason.');
      }
      return;
    }
  }
  if (currentStatus === 'submitted') {
    if (targetStatus === 'settled') {
      if (!hasPermission(actorRole, 'approve.settlement')) {
        throw new AuthorizationError('Settlement requires authorized sign-off.');
      }
      if (!params.utr?.trim()) {
        throw new StateTransitionError('Bank settlement reference / UTR is required.');
      }
      return;
    }
    if (targetStatus === 'rejected' || targetStatus === 'reversed') {
      if (!hasPermission(actorRole, 'approve.settlement') || !params.reason?.trim()) {
        throw new StateTransitionError('Rejecting or reversing a submitted payment requires authorization and reason.');
      }
      return;
    }
  }
  throw new StateTransitionError(`Invalid settlement transition: ${currentStatus} -> ${targetStatus}`);
}

export function assertDenominationTransition(params: {
  currentStatus: DenominationStatus | null;
  currentLocked?: boolean;
  targetStatus: DenominationStatus;
  actorRole: UserRole;
  actorUid: string;
  createdByUid?: string;
  reason?: string;
}): { nextLocked: boolean } {
  const locked = params.currentLocked === true || params.currentStatus === 'approved';
  if (locked) {
    if (params.targetStatus === 'draft' && hasPermission(params.actorRole, 'unlock.approvedRecord') && params.reason?.trim()) {
      return { nextLocked: false };
    }
    throw new StateTransitionError('Approved cash denomination tally is hard-locked.');
  }
  if (params.currentStatus === null) {
    if (params.targetStatus === 'approved') {
      throw new StateTransitionError('Cash tally must be submitted before approval.');
    }
    return { nextLocked: false };
  }
  if (params.currentStatus === 'draft') {
    if (params.targetStatus === 'draft' || params.targetStatus === 'submitted') {
      return { nextLocked: false };
    }
    throw new StateTransitionError('Draft cash tally must be submitted before approval.');
  }
  if (params.currentStatus === 'submitted') {
    if (params.targetStatus === 'approved') {
      if (!canApproveSubmittedRecord(params.actorRole, params.actorUid, params.createdByUid, 'approve.cashDenomination')) {
        throw new AuthorizationError('Not authorized to approve this cash denomination tally.');
      }
      return { nextLocked: true };
    }
    if (params.targetStatus === 'draft') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted cash tally requires supervisor permission and a reason.');
      }
      return { nextLocked: false };
    }
  }
  throw new StateTransitionError(`Invalid denomination transition: ${params.currentStatus} -> ${params.targetStatus}`);
}

export function assertExpenseTransition(params: {
  currentStatus: ExpenseStatus | null;
  targetStatus: ExpenseStatus;
  actorRole: UserRole;
  reason?: string;
  businessDayClosed?: boolean;
}): { nextLocked: boolean } {
  if (params.businessDayClosed && !hasPermission(params.actorRole, 'adjustment.financial')) {
    throw new AuthorizationError(
      'Expenses belonging to CLOSED or VERIFIED business days cannot be modified without Owner/Admin/Super Admin adjustment authorization.'
    );
  }
  const cur = params.currentStatus;
  if (cur === 'approved' || cur === 'locked') {
    if (params.targetStatus === 'reversed') {
      if (!hasPermission(params.actorRole, 'reversal.expense') || !params.reason?.trim()) {
        throw new AuthorizationError('Reversing an approved expense requires Owner/Admin/Super Admin role and a mandatory reason.');
      }
      return { nextLocked: true };
    }
    throw new StateTransitionError('Approved expenses cannot be edited or physically deleted. Create a reversal record instead.');
  }
  if (cur === 'reversed' || cur === 'cancelled') {
    throw new StateTransitionError('Reversed/cancelled expenses are immutable.');
  }
  if (params.targetStatus === 'approved') {
    if (!hasPermission(params.actorRole, 'approve.expense')) {
      throw new AuthorizationError('Only Supervisor/Manager, Owner, Admin, or Super Admin can approve expenses.');
    }
    return { nextLocked: true };
  }
  return { nextLocked: false };
}

export function assertDailyClosingTransition(params: {
  currentStatus: DailyClosingStatus | null;
  targetStatus: DailyClosingStatus;
  actorRole: UserRole;
  reason?: string;
}): { nextLocked: boolean } {
  const cur = params.currentStatus ?? 'open';
  const target = params.targetStatus;

  if (cur === 'closed' || cur === 'verified') {
    if (target === 'verified' && cur === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyVerify')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can verify a closed business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'open') {
      if (!hasPermission(params.actorRole, 'reopen.closedBusinessDay')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can reopen a CLOSED or VERIFIED business day.');
      }
      if (!params.reason || params.reason.trim().length < 5) {
        throw new StateTransitionError('A mandatory reason (at least 5 characters) is required to reopen a closed business day.');
      }
      return { nextLocked: false };
    }
    throw new StateTransitionError(`Business day is ${cur.toUpperCase()} and protected from direct edits.`);
  }

  if (cur === 'open') {
    if (target === 'open') return { nextLocked: false };
    if (target === 'submitted') {
      if (!hasPermission(params.actorRole, 'submit.dailyClosing')) {
        throw new AuthorizationError('Only Supervisor/Manager or higher can submit a daily closing.');
      }
      return { nextLocked: false };
    }
    if (target === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyClose')) {
        throw new AuthorizationError('Only Supervisor/Manager or higher can close a business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'verified') {
      if (!hasPermission(params.actorRole, 'approve.dailyVerify')) {
        throw new AuthorizationError('Only Owner, Admin, or Super Admin can mark a day as VERIFIED.');
      }
      return { nextLocked: true };
    }
  }

  if (cur === 'submitted') {
    if (target === 'closed') {
      if (!hasPermission(params.actorRole, 'approve.dailyClose')) {
        throw new AuthorizationError('Not authorized to close business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'verified') {
      if (!hasPermission(params.actorRole, 'approve.dailyVerify')) {
        throw new AuthorizationError('Not authorized to verify business day.');
      }
      return { nextLocked: true };
    }
    if (target === 'open') {
      if (!hasPermission(params.actorRole, 'return.forCorrection') || !params.reason?.trim()) {
        throw new StateTransitionError('Returning a submitted closing requires supervisor role and a reason.');
      }
      return { nextLocked: false };
    }
  }

  throw new StateTransitionError(`Invalid business day closing transition: ${cur} -> ${target}`);
}

export function assertStaffRoleMutationAllowed(
  actorRole: UserRole,
  targetRole: UserRole,
  existingTargetRole?: UserRole
): void {
  if (!canAssignRole(actorRole, targetRole, existingTargetRole)) {
    throw new AuthorizationError(
      'Privilege escalation blocked: Admin cannot grant, modify, or revoke the Super Admin role.'
    );
  }
}

/**
 * Deterministic in-memory atomic transaction store used by backend/tests to verify
 * concurrency safety, optimistic locking, and idempotency under parallel requests.
 */
export class AtomicRecordEngine<T extends { recordVersion?: number; idempotencyKey?: string }> {
  private readonly records = new Map<string, T>();
  private readonly idempotencyKeys = new Map<string, string>();
  private readonly locks = new Set<string>();

  get(id: string): T | undefined {
    const val = this.records.get(id);
    return val ? structuredClone(val) : undefined;
  }

  setSeed(id: string, value: T): void {
    this.records.set(id, structuredClone(value));
    if (value.idempotencyKey) {
      this.idempotencyKeys.set(value.idempotencyKey, id);
    }
  }

  async executeAtomic<R>(params: {
    lockKey: string;
    idempotencyKey?: string;
    handler: (
      read: (id: string) => T | undefined,
      write: (id: string, value: T) => void
    ) => R;
  }): Promise<{ result: R; deduplicated: boolean }> {
    // Immediate atomic claim of lockKey (simulates Firestore optimistic transaction conflict)
    if (this.locks.has(params.lockKey)) {
      throw new ConcurrencyConflictError(params.lockKey, -1, -1);
    }
    this.locks.add(params.lockKey);
    try {
      if (params.idempotencyKey && this.idempotencyKeys.has(params.idempotencyKey)) {
        throw new DuplicateIdempotencyError(
          `Duplicate financial mutation blocked for idempotency key: ${params.idempotencyKey}`
        );
      }
      // Yield one microtask so concurrent callers race genuinely on the same lockKey
      await Promise.resolve();

      const stagedWrites = new Map<string, T>();
      const read = (id: string): T | undefined => {
        if (stagedWrites.has(id)) return structuredClone(stagedWrites.get(id)!);
        return this.get(id);
      };
      const write = (id: string, value: T): void => {
        stagedWrites.set(id, structuredClone(value));
      };

      const result = params.handler(read, write);

      // Commit staged writes atomically
      for (const [k, v] of stagedWrites.entries()) {
        this.records.set(k, v);
      }
      if (params.idempotencyKey) {
        this.idempotencyKeys.set(params.idempotencyKey, params.lockKey);
      }
      return { result, deduplicated: false };
    } finally {
      this.locks.delete(params.lockKey);
    }
  }
}
