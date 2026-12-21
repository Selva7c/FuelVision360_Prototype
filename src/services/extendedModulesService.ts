import {
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { hasPermission } from '../security/rbac';
import type {
  CreditCustomer,
  CreditLedgerEntry,
  FuelProductCode,
  FuelTank,
  Lubricant2TMeterReading,
  LubricantEntryStatus,
  LubricantProduct,
  LubricantTransaction,
  StockAdjustment,
  TankDip,
  TankDipStatus,
  TankerReceipt,
  UserRole,
} from '../types/models';
import {
  buildIdempotencyKey,
  calculateCustomerBalancesFromLedger,
  calculateNozzleReading,
  normalizeIdentifier,
  normalizeUtr,
  normalizeVoucherNumber,
  validateTankerReceiptQuantity,
} from '../utils/calculations';
import { roundTo } from '../utils/formatting';
import { buildAuditPayload, clampStr, logAuditEvent, makeId } from './auditService';
import {
  assertRecordVersion,
  assertTankDipTransition,
  AuthorizationError,
  DuplicateIdempotencyError,
  StateTransitionError,
} from './transactionGuards';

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

  const id = params.existing?.id || makeId('m2t');
  const ref = doc(db, 'lubricant2TMeterReadings', id);
  const now = serverTimestamp();
  const locked = params.targetStatus === 'approved';

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const serverData = snap.exists() ? (snap.data() as Lubricant2TMeterReading) : null;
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
          idempotencyKey: buildIdempotencyKey('2t_meter', params.stationId, params.businessDate, params.machineName),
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

export type { FuelProductCode };
