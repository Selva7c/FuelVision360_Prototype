import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Database,
  Edit2,
  Flame,
  Fuel,
  Gauge,
  Info,
  Link2,
  ShieldAlert,
  SlidersHorizontal,
  TrendingUp,
  Truck,
  CheckCircle2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Send,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { buildFriendlyTankMappingGuide } from '../utils/tankMappingGuidance';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import { ChartCard, ColorfulStatCard, IconBadge, ScreenHeroBanner } from '../components/ScreenVisuals';
import { parseFriendlyError } from '../firebase';
import {
  canApproveSubmittedRecord,
  canEditProtectedField,
  hasPermission,
} from '../utils/calculations';
import {
  deleteRetailShift,
  approveTankerReceipt,
  createStockAdjustment,
  postTankerReceipt,
  saveRetailShiftEntry,
  saveTankDipEntry,
  type RetailReadingDraftInput,
} from '../services/firestoreService';
import type {
  MasterDataBundle,
  RetailNozzleReading,
  RetailStatus,
  RetailTransaction,
  StockAdjustment,
  TankDip,
  TankerReceipt,
  UserProfile,
  UserRole,
} from '../types/models';
import {
  aggregateRetailReadings,
  calculateNozzleReading,
  findPriorApprovedOpeningReading,
  isRecordHardLocked,
  calculateTankBookAndVariance,
  resolveEffectiveRateDetailed,
  validateTankerReceiptQuantity,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatIndianNumber, formatTimestampIST } from '../utils/formatting';

interface DraftRow {
  localId: string;
  readingId?: string;
  nozzleId: string;
  dispenserId: string;
  dispenserName: string;
  nozzleNumber: string;
  tankId?: string;
  productCode: 'MS' | 'HSD';
  openingReading: string;
  suggestedOpeningReading?: number;
  carryoverSourceShiftId?: string;
  carryoverSourceLabel?: string;
  openingOverrideReason: string;
  closingReading: string;
  testingQty: string;
  testingReturnedToTank?: boolean;
  sellingRate: string;
  rateSource?: 'transaction_snapshot' | 'rate_history' | 'active_product_rate' | 'missing_historical_rate';
  rateMissingFlag?: boolean;
  isRollover: boolean;
  meterCapacity: string;
  rolloverReference: string;
  rolloverReason: string;
}

interface RetailScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

export const RetailScreen: React.FC<RetailScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  transactions,
  readings,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('retail');
  const isSuperAdmin = effectiveRole === 'super_admin';
  const canEditRate = canEditProtectedField(effectiveRole, 'retail_selling_rate');
  const canEditMeterCap = canEditProtectedField(effectiveRole, 'meter_rollover_capacity');
  const canUnlockApproved = hasPermission(effectiveRole, 'unlock.approvedRecord');
  const canReturnSubmitted = hasPermission(effectiveRole, 'return.forCorrection');

  const activeShifts = useMemo(() => masterData.shifts.filter((s) => s.active), [masterData.shifts]);
  const activeNozzles = useMemo(() => {
    const enabledCodes = new Set(masterData.fuelProducts.filter((p) => p.active).map((p) => p.code));
    return masterData.nozzles.filter((n) => n.active && enabledCodes.has(n.productCode));
  }, [masterData.nozzles, masterData.fuelProducts]);

  // Active staff from shared `staff` collection for dropdown assignment
  const activeStaff = useMemo(
    () => masterData.staff.filter((s) => s.isActive),
    [masterData.staff]
  );

  const dateTransactions = useMemo(
    () => transactions.filter((t) => t.businessDate === businessDate),
    [transactions, businessDate]
  );

  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [shiftId, setShiftId] = useState<string>('');
  const [staffId, setStaffId] = useState<string>('');
  const [operatorName, setOperatorName] = useState<string>(userProfile.displayName);
  const [remarks, setRemarks] = useState<string>('');
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [saving, setSaving] = useState(false);

  const [actionReason, setActionReason] = useState('');
  const [confirmAction, setConfirmAction] = useState<{
    mode: 'submit' | 'approve' | 'return' | 'unlock' | 'delete';
  } | null>(null);

  const selectedTx = useMemo(
    () => dateTransactions.find((t) => t.id === selectedTxId) ?? null,
    [dateTransactions, selectedTxId]
  );

  // Authoritative hard-lock status derived from persisted server state (never component-only!)
  const isApprovedLocked = useMemo(() => isRecordHardLocked(selectedTx), [selectedTx]);
  const isSubmittedReadOnly = Boolean(selectedTx && selectedTx.status === 'submitted');
  // Operational inputs are read-only whenever APPROVED (hard-locked for ALL roles until audited unlock) OR SUBMITTED
  const isFormReadOnly = isApprovedLocked || isSubmittedReadOnly;

  const canApproveCurrent = useMemo(() => {
    if (!selectedTx || selectedTx.status !== 'submitted') return false;
    return canApproveSubmittedRecord(effectiveRole, userProfile.uid, selectedTx.createdBy, 'approve.retailShift');
  }, [selectedTx, effectiveRole, userProfile.uid]);

  // Build fresh rows using ONLY prior APPROVED shifts for opening meter carryover (Section 5.4)
  const buildDefaultRows = (): DraftRow[] => {
    const productMap = new Map(masterData.fuelProducts.map((p) => [p.code, p]));
    const defaultCap = masterData.config?.defaultMeterCapacity ?? 999999.99;
    return activeNozzles.map((noz) => {
      const carryover = findPriorApprovedOpeningReading({
        nozzleId: noz.id,
        businessDate,
        readings,
        transactions,
      });
      const fallbackRate = productMap.get(noz.productCode)?.currentRate ?? 0;
      const rateInfo = resolveEffectiveRateDetailed(
        noz.productCode,
        businessDate,
        masterData.rateHistory,
        fallbackRate
      );
      return {
        localId: `row_${noz.id}_${Math.random().toString(36).slice(2, 6)}`,
        nozzleId: noz.id,
        dispenserId: noz.dispenserId,
        dispenserName: noz.dispenserName,
        nozzleNumber: noz.nozzleNumber,
        tankId: noz.tankId,
        productCode: noz.productCode,
        openingReading: String(carryover.suggestedOpening),
        suggestedOpeningReading: carryover.suggestedOpening,
        carryoverSourceShiftId: carryover.sourceShiftId,
        carryoverSourceLabel: carryover.sourceShiftId
          ? `${carryover.sourceShiftName || 'Prior Shift'} (${formatDateDDMMYYYY(carryover.sourceDate || '')})`
          : undefined,
        openingOverrideReason: '',
        closingReading: String(carryover.suggestedOpening),
        testingQty: '0',
        testingReturnedToTank: false,
        sellingRate: String(rateInfo.rate),
        rateSource: rateInfo.source,
        rateMissingFlag: rateInfo.rateMissingFlag,
        isRollover: false,
        meterCapacity: String(noz.meterCapacity ?? defaultCap),
        rolloverReference: '',
        rolloverReason: '',
      };
    });
  };

  // Load existing shift OR cleanly initialize new shift (prevents stale form leakage!)
  useEffect(() => {
    if (selectedTx) {
      setShiftId(selectedTx.shiftId);
      setStaffId(selectedTx.staffId || '');
      // Historical transactions ALWAYS preserve their original displayed staff name
      setOperatorName(selectedTx.operatorName);
      setRemarks(selectedTx.remarks || '');
      const txReadings = readings.filter((r) => r.transactionId === selectedTx.id);
      const nozzleTankMap = new Map(masterData.nozzles.map((n) => [n.id, n.tankId]));
      setRows(
        txReadings.map((r) => ({
          localId: r.id,
          readingId: r.id,
          nozzleId: r.nozzleId,
          dispenserId: r.dispenserId,
          dispenserName: r.dispenserName,
          nozzleNumber: r.nozzleNumber,
          tankId: r.tankId || nozzleTankMap.get(r.nozzleId),
          productCode: r.productCode,
          openingReading: String(r.openingReading),
          suggestedOpeningReading: r.suggestedOpeningReading,
          carryoverSourceShiftId: r.carryoverSourceShiftId,
          carryoverSourceLabel: r.carryoverSourceShiftId ? `Ref: ${r.carryoverSourceShiftId}` : undefined,
          openingOverrideReason: r.openingOverrideReason || '',
          closingReading: String(r.closingReading),
          testingQty: String(r.testingQty),
          testingReturnedToTank: Boolean(r.testingReturnedToTank),
          sellingRate: String(r.sellingRate),
          rateSource: r.rateSource || 'transaction_snapshot',
          rateMissingFlag: Boolean(r.rateMissingFlag),
          isRollover: Boolean(r.isRollover),
          meterCapacity: String(r.meterCapacity || masterData.config?.defaultMeterCapacity || 999999.99),
          rolloverReference: r.rolloverReference || '',
          rolloverReason: r.rolloverReason || '',
        }))
      );
    } else {
      const usedShiftIds = new Set(dateTransactions.map((t) => t.shiftId));
      const nextShift = activeShifts.find((s) => !usedShiftIds.has(s.id)) ?? activeShifts[0];
      setShiftId(nextShift?.id || '');
      const defaultStaff = activeStaff.find((s) => s.linkedUserUid === userProfile.uid) ?? activeStaff[0];
      setStaffId(defaultStaff?.staffId || '');
      setOperatorName(defaultStaff?.staffName || userProfile.displayName);
      setRemarks('');
      setRows(buildDefaultRows());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessDate, selectedTxId, masterData.nozzles.length, activeShifts.length]);

  useEffect(() => {
    const firstForDate = transactions.find((t) => t.businessDate === businessDate);
    setSelectedTxId(firstForDate ? firstForDate.id : null);
  }, [businessDate, transactions]);

  const evaluatedRows = useMemo(() => {
    return rows.map((row) => {
      const calc = calculateNozzleReading({
        openingReading: Number(row.openingReading),
        closingReading: Number(row.closingReading),
        testingQty: Number(row.testingQty),
        sellingRate: Number(row.sellingRate),
        isRollover: row.isRollover,
        meterCapacity: Number(row.meterCapacity),
        requirePositiveRate: true,
      });
      const isOpeningOverridden =
        row.carryoverSourceShiftId !== undefined &&
        typeof row.suggestedOpeningReading === 'number' &&
        Math.abs(Number(row.openingReading) - row.suggestedOpeningReading) > 0.001;
      return { row, calc, isOpeningOverridden };
    });
  }, [rows]);

  const liveTotals = useMemo(() => {
    return aggregateRetailReadings(
      evaluatedRows.map((item) => ({
        productCode: item.row.productCode,
        netLitres: item.calc.netLitres,
        salesAmount: item.calc.salesAmount,
      }))
    );
  }, [evaluatedRows]);

  const validationErrors = useMemo(() => {
    const errs: string[] = [];
    if (!shiftId) errs.push('Please select a shift.');
    if (!operatorName.trim()) errs.push('Shift operator is required.');
    if (rows.length === 0) errs.push('Add at least one nozzle reading row.');
    const nozzleSet = new Set<string>();
    evaluatedRows.forEach((item, idx) => {
      if (nozzleSet.has(item.row.nozzleId)) {
        errs.push(`Duplicate nozzle selected on Row ${idx + 1} (${item.row.nozzleNumber}).`);
      }
      nozzleSet.add(item.row.nozzleId);
      item.calc.errors.forEach((e) => {
        errs.push(`Row ${idx + 1} (${item.row.nozzleNumber}): ${e}`);
      });
      if (item.isOpeningOverridden && !item.row.openingOverrideReason.trim()) {
        errs.push(`Row ${idx + 1} (${item.row.nozzleNumber}): Opening carryover was overridden — enter an override reason.`);
      }
      if (item.row.isRollover && (!item.row.rolloverReference.trim() || !item.row.rolloverReason.trim())) {
        errs.push(`Row ${idx + 1} (${item.row.nozzleNumber}): Meter rollover requires both a rollover reference and reason.`);
      }
    });
    return errs;
  }, [shiftId, operatorName, rows.length, evaluatedRows]);

  const handleRowChange = (localId: string, field: keyof DraftRow, value: string | boolean) => {
    if (isFormReadOnly) return;
    setRows((prev) =>
      prev.map((r) => {
        if (r.localId !== localId) return r;
        if (field === 'nozzleId' && typeof value === 'string') {
          const found = activeNozzles.find((n) => n.id === value);
          if (!found) return r;
          const productMap = new Map(masterData.fuelProducts.map((p) => [p.code, p]));
          const rateInfo = resolveEffectiveRateDetailed(
            found.productCode,
            businessDate,
            masterData.rateHistory,
            productMap.get(found.productCode)?.currentRate ?? 0
          );
          const carryover = findPriorApprovedOpeningReading({
            nozzleId: found.id,
            businessDate,
            readings,
            transactions,
          });
          return {
            ...r,
            nozzleId: found.id,
            dispenserId: found.dispenserId,
            dispenserName: found.dispenserName,
            nozzleNumber: found.nozzleNumber,
            productCode: found.productCode,
            openingReading: String(carryover.suggestedOpening),
            suggestedOpeningReading: carryover.suggestedOpening,
            carryoverSourceShiftId: carryover.sourceShiftId,
            carryoverSourceLabel: carryover.sourceShiftId
              ? `${carryover.sourceShiftName || 'Prior Shift'} (${formatDateDDMMYYYY(carryover.sourceDate || '')})`
              : undefined,
            sellingRate: String(rateInfo.rate),
            rateSource: rateInfo.source,
            rateMissingFlag: rateInfo.rateMissingFlag,
          };
        }
        return { ...r, [field]: value };
      })
    );
  };

  const handleAddRow = () => {
    if (isFormReadOnly) return;
    const usedIds = new Set(rows.map((r) => r.nozzleId));
    const nextNozzle = activeNozzles.find((n) => !usedIds.has(n.id)) ?? activeNozzles[0];
    if (!nextNozzle) return;
    const productMap = new Map(masterData.fuelProducts.map((p) => [p.code, p]));
    const rateInfo = resolveEffectiveRateDetailed(
      nextNozzle.productCode,
      businessDate,
      masterData.rateHistory,
      productMap.get(nextNozzle.productCode)?.currentRate ?? 0
    );
    const carryover = findPriorApprovedOpeningReading({
      nozzleId: nextNozzle.id,
      businessDate,
      readings,
      transactions,
    });
    setRows((prev) => [
      ...prev,
      {
        localId: `row_extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        nozzleId: nextNozzle.id,
        dispenserId: nextNozzle.dispenserId,
        dispenserName: nextNozzle.dispenserName,
        nozzleNumber: nextNozzle.nozzleNumber,
        productCode: nextNozzle.productCode,
        openingReading: String(carryover.suggestedOpening),
        suggestedOpeningReading: carryover.suggestedOpening,
        carryoverSourceShiftId: carryover.sourceShiftId,
        carryoverSourceLabel: carryover.sourceShiftId
          ? `${carryover.sourceShiftName || 'Prior Shift'} (${formatDateDDMMYYYY(carryover.sourceDate || '')})`
          : undefined,
        openingOverrideReason: '',
        closingReading: String(carryover.suggestedOpening),
        testingQty: '0',
        testingReturnedToTank: false,
        sellingRate: String(rateInfo.rate),
        rateSource: rateInfo.source,
        rateMissingFlag: rateInfo.rateMissingFlag,
        isRollover: false,
        meterCapacity: String(nextNozzle.meterCapacity ?? masterData.config?.defaultMeterCapacity ?? 999999.99),
        rolloverReference: '',
        rolloverReason: '',
      },
    ]);
  };

  const handleRemoveRow = (localId: string) => {
    if (isFormReadOnly) return;
    setRows((prev) => prev.filter((r) => r.localId !== localId));
  };

  const persistShift = async (
    targetStatus: RetailStatus,
    opts?: { isReturnForCorrection?: boolean; isExceptionalUnlock?: boolean; reason?: string }
  ) => {
    if (!opts?.isExceptionalUnlock && !opts?.isReturnForCorrection && validationErrors.length > 0) {
      notify('error', validationErrors[0]);
      return;
    }

    if (!opts?.isExceptionalUnlock && !opts?.isReturnForCorrection && targetStatus !== 'draft') {
      const activeTankIds = new Set(masterData.tanks.filter((t) => t.active).map((t) => t.id));
      const unmappedRow = evaluatedRows.find(({ row }) => !row.tankId || !activeTankIds.has(row.tankId));
      if (unmappedRow) {
        notify(
          'error',
          `Nozzle "${unmappedRow.row.nozzleNumber}" is not linked to an active fuel tank.`,
          {
            explicitCode: 'FV_CFG_NOZZLE_UNMAPPED',
            nozzleLabel: unmappedRow.row.nozzleNumber,
            operation: 'submit_retail_shift',
          }
        );
        return;
      }
    }

    if (!selectedTx) {
      const duplicate = dateTransactions.find((t) => t.shiftId === shiftId);
      if (duplicate) {
        notify(
          'error',
          `A retail entry for ${duplicate.shiftName} already exists on ${formatDateDDMMYYYY(businessDate)}. Select it above instead of creating a duplicate.`
        );
        return;
      }
    }

    const shiftObj = masterData.shifts.find((s) => s.id === shiftId);
    if (!shiftObj) {
      notify('error', 'Selected shift not found in station configuration.');
      return;
    }

    const readingPayload: RetailReadingDraftInput[] = evaluatedRows.map(({ row, calc }) => ({
      id: row.readingId,
      dispenserId: row.dispenserId,
      dispenserName: row.dispenserName,
      nozzleId: row.nozzleId,
      nozzleNumber: row.nozzleNumber,
      tankId: row.tankId,
      productCode: row.productCode,
      openingReading: Number(row.openingReading),
      closingReading: Number(row.closingReading),
      grossDispensedLitres: calc.grossDispensedLitres,
      testingQty: Number(row.testingQty),
      testingReturnedToTank: Boolean(row.testingReturnedToTank),
      netLitres: calc.netLitres,
      sellingRate: Number(row.sellingRate),
      rateSource: row.rateSource || 'transaction_snapshot',
      rateMissingFlag: Boolean(row.rateMissingFlag),
      salesAmount: calc.salesAmount,
      carryoverSourceShiftId: row.carryoverSourceShiftId,
      suggestedOpeningReading: row.suggestedOpeningReading,
      openingOverrideReason: row.openingOverrideReason,
      isRollover: row.isRollover,
      meterCapacity: Number(row.meterCapacity),
      rolloverReference: row.rolloverReference,
      rolloverReason: row.rolloverReason,
    }));

    const existingReadingIds = selectedTx
      ? readings.filter((r) => r.transactionId === selectedTx.id).map((r) => r.id)
      : [];

    setSaving(true);
    try {
      const savedTxId = await saveRetailShiftEntry({
        existingTransaction: selectedTx,
        existingReadingIds,
        stationId,
        businessDate,
        shiftId: shiftObj.id,
        shiftName: shiftObj.name,
        staffId: staffId || undefined,
        operatorName: operatorName.trim(),
        status: targetStatus,
        remarks,
        reason: opts?.reason,
        isReturnForCorrection: opts?.isReturnForCorrection,
        isExceptionalUnlock: opts?.isExceptionalUnlock,
        totals: liveTotals,
        readings: readingPayload,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setSelectedTxId(savedTxId);
      setActionReason('');
      notify(
        'success',
        opts?.isExceptionalUnlock
          ? 'Approved shift unlocked with full audit history. Re-submission and re-approval are required.'
          : opts?.isReturnForCorrection
          ? 'Submitted shift returned to DRAFT for correction with recorded reason.'
          : targetStatus === 'draft'
          ? 'Retail shift saved as DRAFT in Cloud Firestore.'
          : targetStatus === 'approved'
          ? 'Retail shift APPROVED and hard-locked in Cloud Firestore.'
          : 'Retail shift SUBMITTED for supervisor review.'
      );
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
      setConfirmAction(null);
    }
  };

  const handleDeleteShift = async () => {
    if (!selectedTx) return;
    setSaving(true);
    try {
      const rIds = readings.filter((r) => r.transactionId === selectedTx.id).map((r) => r.id);
      await deleteRetailShift(
        selectedTx,
        rIds,
        userProfile.uid,
        userProfile.displayName,
        effectiveRole,
        actionReason || 'Draft shift removed'
      );
      setSelectedTxId(null);
      await onDataChanged();
      notify('success', 'Draft retail shift deleted.');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
      setConfirmAction(null);
    }
  };

  if (activeNozzles.length === 0 || activeShifts.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center max-w-xl mx-auto">
        <h2 className="font-display text-lg font-semibold text-slate-900">Station Setup Required</h2>
        <p className="mt-2 text-sm text-slate-600">
          Configure at least one active Fuel Product (MS/HSD), Dispenser, Nozzle, and Shift in Admin / Super Admin Configuration before recording retail meter readings.
        </p>
      </div>
    );
  }

  const nozzleChartData = useMemo(
    () =>
      evaluatedRows.map((item) => ({
        name: item.row.nozzleNumber || 'Nozzle',
        product: item.row.productCode,
        litres: Math.max(0, Number(item.calc.netLitres || 0)),
        amount: Math.max(0, Number(item.calc.salesAmount || 0)),
      })),
    [evaluatedRows]
  );

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Retail Forecourt Hero Banner */}
      <ScreenHeroBanner
        title={`Retail MS & HSD Sales — ${formatDateDDMMYYYY(businessDate)}`}
        icon={Fuel}
        tone="amber"
        image="station"
        imageAlt="Fuel dispensers on petrol pump forecourt"
        subtitle="Net Litres = Closing Meter − Opening Meter − Testing · Amount = Net Litres × Applicable Rate · Lifecycle: DRAFT → SUBMITTED → APPROVED"
        actions={
          <button
            type="button"
            onClick={() => {
              setSelectedTxId(null);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            New Shift Entry
          </button>
        }
      />

      {/* Colourful Live Shift KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <ColorfulStatCard
          label="MS (Petrol) Shift Sales"
          value={formatINR(liveTotals.msAmount)}
          subtext={`${formatIndianNumber(liveTotals.msLitres, 2)} Litres`}
          icon={Fuel}
          tone="emerald"
        />
        <ColorfulStatCard
          label="HSD (Diesel) Shift Sales"
          value={formatINR(liveTotals.hsdAmount)}
          subtext={`${formatIndianNumber(liveTotals.hsdLitres, 2)} Litres`}
          icon={Flame}
          tone="amber"
        />
        <ColorfulStatCard
          label="Combined Shift Revenue"
          value={formatINR(liveTotals.totalAmount)}
          subtext={`${formatIndianNumber(liveTotals.totalLitres, 2)} Litres total`}
          icon={TrendingUp}
          tone="indigo"
        />
        <ColorfulStatCard
          label="Active Nozzles & Shifts"
          value={`${evaluatedRows.length} Nozzles`}
          subtext={`${dateTransactions.length} shift(s) saved today`}
          icon={Gauge}
          tone="sky"
        />
      </div>

      {/* Live Nozzle Output Chart */}
      <ChartCard
        title="Nozzle-by-Nozzle Volume (Litres)"
        subtitle="Live comparison across active MS (green) and HSD (amber) nozzles in the current shift"
        icon={BarChart3}
        tone="amber"
        heightClass="h-52"
        empty={nozzleChartData.every((d) => d.litres <= 0)}
        emptyMessage="Enter opening and closing meter readings below to visualize nozzle output live."
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={nozzleChartData} margin={{ top: 8, right: 16, left: 4, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `${v} L`} />
            <Tooltip
              formatter={(val, _name, item) => [
                `${formatIndianNumber(Number(val ?? 0), 2)} L (${formatINR(Number(item?.payload?.amount ?? 0))})`,
                item?.payload?.product === 'MS' ? 'MS Petrol' : 'HSD Diesel',
              ]}
              contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
            />
            <Bar dataKey="litres" radius={[6, 6, 0, 0]} maxBarSize={52}>
              {nozzleChartData.map((entry, idx) => (
                <Cell key={`${entry.name}-${idx}`} fill={entry.product === 'MS' ? '#10b981' : '#f59e0b'} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* Shift Selector Strip */}
      {dateTransactions.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div>
            <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
              Saved Shifts for {formatDateDDMMYYYY(businessDate)}
            </div>
            <div className="flex flex-wrap gap-2">
              {dateTransactions.map((tx) => {
                const active = tx.id === selectedTxId;
                const locked = isRecordHardLocked(tx);
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => setSelectedTxId(tx.id)}
                    className={`px-3 py-2 text-left rounded-md border text-xs transition-colors ${
                      active
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <div className="font-semibold flex items-center gap-1.5">
                      {locked && <Lock className="w-3 h-3 text-emerald-500" aria-hidden="true" />}
                      {tx.shiftName}
                    </div>
                    <div className={`font-num mt-0.5 ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                      {formatINR(tx.totalAmount)} · {tx.status.toUpperCase()} (v{tx.recordVersion ?? 1})
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Hard-Lock & Submitted Status Banners */}
      {isApprovedLocked && (
        <div className="p-4 rounded-md border border-emerald-300 bg-emerald-50 flex flex-wrap items-center justify-between gap-4 text-sm text-emerald-950">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" aria-hidden="true" />
            <div>
              <div className="font-semibold">
                APPROVED &amp; HARD-LOCKED (Ref: {selectedTx?.approvalReference || selectedTx?.id})
              </div>
              <p className="text-xs text-emerald-900 mt-0.5">
                All operational inputs, nozzle rows, rates, and deletion controls are permanently read-only after approval.
                {selectedTx?.approvedByName ? ` Approved by ${selectedTx.approvedByName} (${formatTimestampIST(selectedTx.approvedAt)}).` : ''}
              </p>
            </div>
          </div>
          {canUnlockApproved && (
            <button
              type="button"
              onClick={() => {
                setActionReason('');
                setConfirmAction({ mode: 'unlock' });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 rounded-md hover:bg-amber-200 whitespace-nowrap"
            >
              <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
              Exceptional Unlock (Audited)
            </button>
          )}
        </div>
      )}

      {isSubmittedReadOnly && (
        <div className="p-4 rounded-md border border-amber-200 bg-amber-50 flex flex-wrap items-center justify-between gap-4 text-sm text-amber-950">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
            <div>
              <div className="font-semibold">SUBMITTED — Pending Supervisor / Owner Review</div>
              <p className="text-xs text-amber-900 mt-0.5">
                Ordinary editing is disabled while submitted. Authorized reviewers can approve &amp; lock or return to DRAFT with a mandatory reason.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canReturnSubmitted && (
              <button
                type="button"
                onClick={() => {
                  setActionReason('');
                  setConfirmAction({ mode: 'return' });
                }}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-900 bg-white border border-amber-300 rounded-md hover:bg-amber-100 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Return for Correction
              </button>
            )}
            {canApproveCurrent && (
              <button
                type="button"
                onClick={() => setConfirmAction({ mode: 'approve' })}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                Approve &amp; Lock
              </button>
            )}
          </div>
        </div>
      )}

      {selectedTx?.rejectedReason && selectedTx.status === 'draft' && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <div>
            <strong>Returned for Correction:</strong> {selectedTx.rejectedReason}
          </div>
        </div>
      )}

      {/* Shift Header Details */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="retail-shift" className="block text-xs font-medium text-slate-700 mb-1">
              Shift
            </label>
            <select
              id="retail-shift"
              value={shiftId}
              onChange={(e) => setShiftId(e.target.value)}
              disabled={isFormReadOnly || Boolean(selectedTx)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none disabled:bg-slate-100"
            >
              {activeShifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.startTime}–{s.endTime})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="retail-operator" className="block text-xs font-medium text-slate-700 mb-1">
              Shift Operator (Shared Staff Directory)
            </label>
            {activeStaff.length > 0 && !selectedTx ? (
              <select
                id="retail-operator"
                value={staffId}
                disabled={isFormReadOnly}
                onChange={(e) => {
                  const chosen = activeStaff.find((s) => s.staffId === e.target.value);
                  setStaffId(e.target.value);
                  if (chosen) setOperatorName(chosen.staffName);
                }}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none disabled:bg-slate-100"
              >
                {activeStaff.map((s) => (
                  <option key={s.staffId} value={s.staffId}>
                    {s.staffName} ({s.staffCode})
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="retail-operator"
                type="text"
                value={operatorName}
                onChange={(e) => setOperatorName(e.target.value)}
                disabled={isFormReadOnly}
                placeholder="Operator full name"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none disabled:bg-slate-100"
              />
            )}
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="retail-remarks" className="block text-xs font-medium text-slate-700 mb-1">
              Shift Remarks (Optional)
            </label>
            <input
              id="retail-remarks"
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              disabled={isFormReadOnly}
              placeholder="e.g., Tanker decanting completed, meter seal verified"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none disabled:bg-slate-100"
            />
          </div>
        </div>

        {selectedTx && (
          <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
            <span>
              Status: <strong className="text-slate-900">{selectedTx.status.toUpperCase()}</strong>
            </span>
            <span>·</span>
            <span>Version: <strong className="font-num text-slate-900">v{selectedTx.recordVersion ?? 1}</strong></span>
            {selectedTx.staffId && (
              <>
                <span>·</span>
                <span>Staff ID: <strong className="font-num">{selectedTx.staffId}</strong></span>
              </>
            )}
            <span>·</span>
            <span>Updated: {formatTimestampIST(selectedTx.updatedAt)}</span>
            {selectedTx.unlockHistory && selectedTx.unlockHistory.length > 0 && (
              <>
                <span>·</span>
                <span className="text-amber-700 font-medium">
                  Unlocked {selectedTx.unlockHistory.length} time(s) (audited)
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Combined MS & HSD Nozzle Meter Readings Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Nozzle-Wise Meter Readings (MS &amp; HSD Combined)
          </h3>
          {!isFormReadOnly && (
            <button
              type="button"
              onClick={handleAddRow}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add Nozzle Row
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[980px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">Dispenser &amp; Nozzle</th>
                <th className="py-3 px-2">Fuel</th>
                <th className="py-3 px-3 text-right">Opening Meter</th>
                <th className="py-3 px-3 text-right">Closing Meter</th>
                <th className="py-3 px-2 text-center">Rollover</th>
                <th className="py-3 px-3 text-right">Testing (L)</th>
                <th className="py-3 px-3 text-right">Net Litres</th>
                <th className="py-3 px-3 text-right">Rate (₹/L)</th>
                <th className="py-3 px-4 text-right">Sales Amount (₹)</th>
                {!isFormReadOnly && <th className="py-3 px-3 text-center w-12">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {evaluatedRows.map(({ row, calc, isOpeningOverridden }) => {
                const hasError = calc.errors.length > 0;
                return (
                  <React.Fragment key={row.localId}>
                    <tr className={hasError ? 'bg-red-50/40' : 'hover:bg-slate-50/60'}>
                      <td className="py-2.5 px-4">
                        <select
                          aria-label={`Select nozzle for ${row.nozzleNumber}`}
                          value={row.nozzleId}
                          disabled={isFormReadOnly}
                          onChange={(e) => handleRowChange(row.localId, 'nozzleId', e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none disabled:bg-slate-100"
                        >
                          {activeNozzles.map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.dispenserName} — {n.nozzleNumber}
                            </option>
                          ))}
                        </select>
                        {row.carryoverSourceLabel && (
                          <div className="mt-1 text-[11px] text-emerald-700">
                            Carryover from approved: {row.carryoverSourceLabel}
                          </div>
                        )}
                        {hasError && <div className="mt-1 text-xs text-red-700">{calc.errors[0]}</div>}
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        <span
                          className={`text-xs font-semibold ${
                            row.productCode === 'MS' ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {row.productCode}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          aria-label={`Opening reading for ${row.nozzleNumber}`}
                          value={row.openingReading}
                          disabled={isFormReadOnly}
                          onChange={(e) => handleRowChange(row.localId, 'openingReading', e.target.value)}
                          className={`w-28 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border rounded focus:outline-none disabled:bg-slate-100 ${
                            isOpeningOverridden ? 'border-amber-400' : 'border-slate-300'
                          }`}
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          aria-label={`Closing reading for ${row.nozzleNumber}`}
                          value={row.closingReading}
                          disabled={isFormReadOnly}
                          onChange={(e) => handleRowChange(row.localId, 'closingReading', e.target.value)}
                          className={`w-28 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border rounded focus:outline-none disabled:bg-slate-100 ${
                            hasError ? 'border-red-400' : 'border-slate-300'
                          }`}
                        />
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          checked={row.isRollover}
                          disabled={isFormReadOnly}
                          aria-label={`Meter rollover flag for ${row.nozzleNumber}`}
                          onChange={(e) => handleRowChange(row.localId, 'isRollover', e.target.checked)}
                          className="accent-slate-900"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          aria-label={`Testing quantity for ${row.nozzleNumber}`}
                          value={row.testingQty}
                          disabled={isFormReadOnly}
                          onChange={(e) => handleRowChange(row.localId, 'testingQty', e.target.value)}
                          className="w-20 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border border-slate-300 rounded focus:outline-none disabled:bg-slate-100"
                        />
                      </td>
                      <td className="py-2.5 px-3 text-right font-num text-xs font-medium text-slate-900 whitespace-nowrap">
                        {formatIndianNumber(calc.netLitres, 2)}
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          aria-label={`Selling rate for ${row.nozzleNumber}`}
                          value={row.sellingRate}
                          disabled={isFormReadOnly || !canEditRate}
                          title={
                            canEditRate
                              ? 'Editable by Super Admin only'
                              : 'Locked: Rate field is editable by Super Admin only (auto-populated from Fuel Rates)'
                          }
                          onChange={(e) => handleRowChange(row.localId, 'sellingRate', e.target.value)}
                          className="w-24 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border border-slate-300 rounded focus:outline-none disabled:bg-slate-100 disabled:text-slate-600"
                        />
                      </td>
                      <td className="py-2.5 px-4 text-right font-num text-xs font-semibold text-slate-900 whitespace-nowrap">
                        {formatINR(calc.salesAmount)}
                      </td>
                      {!isFormReadOnly && (
                        <td className="py-2.5 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveRow(row.localId)}
                            disabled={rows.length <= 1}
                            aria-label={`Remove row ${row.nozzleNumber}`}
                            className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      )}
                    </tr>

                    {(isOpeningOverridden || row.isRollover) && (
                      <tr className="bg-amber-50/70">
                        <td colSpan={isFormReadOnly ? 9 : 10} className="px-4 py-2.5 text-xs space-y-2">
                          {isOpeningOverridden && (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-amber-900">
                                Opening Override Warning (Suggested: {row.suggestedOpeningReading}):
                              </span>
                              <input
                                type="text"
                                disabled={isFormReadOnly}
                                value={row.openingOverrideReason}
                                onChange={(e) =>
                                  handleRowChange(row.localId, 'openingOverrideReason', e.target.value)
                                }
                                placeholder="Mandatory reason for overriding carried-over opening meter"
                                className="flex-1 min-w-[260px] px-2.5 py-1 text-xs border border-amber-300 rounded bg-white"
                              />
                            </div>
                          )}
                          {row.isRollover && (
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                              <input
                                type="number"
                                step="0.01"
                                disabled={isFormReadOnly || !canEditMeterCap}
                                title={canEditMeterCap ? 'Meter Capacity (Super Admin editable)' : 'Configured meter capacity (Super Admin only)'}
                                value={row.meterCapacity}
                                onChange={(e) => handleRowChange(row.localId, 'meterCapacity', e.target.value)}
                                placeholder="Meter Capacity (e.g., 999999.99)"
                                className="px-2.5 py-1 text-xs font-num border border-amber-300 rounded bg-white disabled:bg-slate-100"
                              />
                              <input
                                type="text"
                                disabled={isFormReadOnly}
                                value={row.rolloverReference}
                                onChange={(e) => handleRowChange(row.localId, 'rolloverReference', e.target.value)}
                                placeholder="Rollover authorization reference *"
                                className="px-2.5 py-1 text-xs border border-amber-300 rounded bg-white"
                              />
                              <input
                                type="text"
                                disabled={isFormReadOnly}
                                value={row.rolloverReason}
                                onChange={(e) => handleRowChange(row.localId, 'rolloverReason', e.target.value)}
                                placeholder="Rollover explanation / calibration note *"
                                className="px-2.5 py-1 text-xs border border-amber-300 rounded bg-white"
                              />
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Totals Footer */}
        <div className="bg-slate-50 border-t border-slate-200 px-5 py-4 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-md p-3.5">
            <div className="text-xs font-medium text-emerald-700">Total MS (Petrol)</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="font-num text-sm font-semibold text-slate-900">
                {formatIndianNumber(liveTotals.msLitres, 2)} L
              </span>
              <span className="font-num text-base font-bold text-slate-900">
                {formatINR(liveTotals.msAmount)}
              </span>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-md p-3.5">
            <div className="text-xs font-medium text-amber-700">Total HSD (Diesel)</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="font-num text-sm font-semibold text-slate-900">
                {formatIndianNumber(liveTotals.hsdLitres, 2)} L
              </span>
              <span className="font-num text-base font-bold text-slate-900">
                {formatINR(liveTotals.hsdAmount)}
              </span>
            </div>
          </div>

          <div className="bg-slate-900 text-white rounded-md p-3.5">
            <div className="text-xs font-medium text-slate-300">Combined Fuel Sales</div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              <span className="font-num text-sm font-semibold text-amber-300">
                {formatIndianNumber(liveTotals.totalLitres, 2)} L
              </span>
              <span className="font-num text-base font-bold text-white">
                {formatINR(liveTotals.totalAmount)}
              </span>
            </div>
          </div>
        </div>

        {/* Action Bar (DRAFT only) */}
        {!isFormReadOnly && (
          <div className="px-5 py-4 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
            <div>
              {selectedTx && selectedTx.status === 'draft' && (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ mode: 'delete' })}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Delete Draft Shift
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void persistShift('draft')}
                disabled={saving || validationErrors.length > 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                {saving ? 'Saving...' : 'Save Draft'}
              </button>

              <button
                type="button"
                onClick={() => setConfirmAction({ mode: 'submit' })}
                disabled={saving || validationErrors.length > 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                Submit for Review
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Reason Modal for Return / Unlock */}
      {(confirmAction?.mode === 'return' || confirmAction?.mode === 'unlock') && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              {confirmAction.mode === 'unlock'
                ? 'Exceptional Unlock of Approved Shift'
                : 'Return Submitted Shift for Correction'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {confirmAction.mode === 'unlock'
                ? 'Original approval history will be preserved. Enter a mandatory audit reason (min 5 characters); re-approval will be required after correction.'
                : 'Enter a mandatory reason explaining what the Shift Operator must correct before resubmitting.'}
            </p>
            <textarea
              rows={3}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder="Enter mandatory audit reason..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                disabled={saving}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || actionReason.trim().length < 5}
                onClick={() =>
                  void persistShift('draft', {
                    isReturnForCorrection: confirmAction.mode === 'return',
                    isExceptionalUnlock: confirmAction.mode === 'unlock',
                    reason: actionReason.trim(),
                  })
                }
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-md hover:bg-amber-800 disabled:opacity-50"
              >
                {saving ? 'Processing...' : confirmAction.mode === 'unlock' ? 'Confirm Audited Unlock' : 'Return to Draft'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmAction !== null && confirmAction.mode !== 'return' && confirmAction.mode !== 'unlock'}
        title={
          confirmAction?.mode === 'delete'
            ? 'Delete Draft Retail Shift?'
            : confirmAction?.mode === 'approve'
            ? 'Approve & Hard-Lock Retail Shift?'
            : 'Submit Retail Shift for Review?'
        }
        description={
          confirmAction?.mode === 'delete'
            ? 'This removes the unsubmitted DRAFT shift header and nozzle readings from Firestore. An audit entry will be recorded.'
            : confirmAction?.mode === 'approve'
            ? `Approve and permanently hard-lock ${formatINR(liveTotals.totalAmount)} (${formatIndianNumber(liveTotals.totalLitres, 2)} L) for ${formatDateDDMMYYYY(businessDate)}?`
            : `Submit ${formatINR(liveTotals.totalAmount)} (${formatIndianNumber(liveTotals.totalLitres, 2)} L) for ${formatDateDDMMYYYY(businessDate)}? Ordinary editing will be disabled until reviewed.`
        }
        confirmLabel={
          confirmAction?.mode === 'delete'
            ? 'Delete Draft'
            : confirmAction?.mode === 'approve'
            ? 'Approve & Hard-Lock'
            : 'Submit Shift'
        }
        variant={confirmAction?.mode === 'delete' ? 'danger' : 'default'}
        busy={saving}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          if (confirmAction?.mode === 'delete') void handleDeleteShift();
          else if (confirmAction?.mode === 'approve') void persistShift('approved');
          else void persistShift('submitted');
        }}
      />

      {!isSuperAdmin && (
        <p className="text-[11px] text-slate-500">
          Note: Selling Rate (₹/L) and Meter Rollover Capacity are protected fields editable by Super Admin only.
        </p>
      )}
    </div>
  );
};


// ===========================================================================
// Fuel Stock, Tank Dip & Tanker Receipts Screen
// ===========================================================================
interface TankStockScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  readings: RetailNozzleReading[];
  tankerReceipts: TankerReceipt[];
  tankDips: TankDip[];
  stockAdjustments: StockAdjustment[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  canOpenDispensersTab?: boolean;
  onOpenDispenserSetup?: () => void;
  onDataChanged: () => Promise<void>;
}

export const TankStockScreen: React.FC<TankStockScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  readings,
  tankerReceipts,
  tankDips,
  stockAdjustments,
  userProfile,
  effectiveRole,
  canOpenDispensersTab = false,
  onOpenDispenserSetup,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('tankStock');
  const activeTanks = useMemo(() => masterData.tanks.filter((t) => t.active), [masterData.tanks]);
  const [selectedTankId, setSelectedTankId] = useState<string>(activeTanks[0]?.id || '');
  const [receiptSearch, setReceiptSearch] = useState('');
  const [receiptStatusFilter, setReceiptStatusFilter] = useState<string>('all');
  const selectedTank = useMemo(
    () => activeTanks.find((t) => t.id === selectedTankId) ?? activeTanks[0] ?? null,
    [activeTanks, selectedTankId]
  );

  const tankCalcs = useMemo(() => {
    return activeTanks.map((tank) => {
      return calculateTankBookAndVariance({
        tank,
        businessDate,
        tankerReceipts,
        readings,
        stockAdjustments,
        tankDips,
        nozzles: masterData.nozzles,
        allProductTanks: activeTanks,
      });
    });
  }, [activeTanks, masterData.nozzles, businessDate, tankerReceipts, readings, stockAdjustments, tankDips]);

  const currentTankCalc = useMemo(
    () => tankCalcs.find((c) => c.tankId === selectedTank?.id) ?? null,
    [tankCalcs, selectedTank]
  );

  // Deduplicated friendly tank-to-nozzle setup guides (one per affected fuel product: MS / HSD)
  const unmappedGuides = useMemo(() => {
    const seenProducts = new Set<string>();
    const guides = [];
    for (const tc of tankCalcs) {
      if (!tc.mappingError || seenProducts.has(tc.productCode)) continue;
      seenProducts.add(tc.productCode);
      guides.push({
        productCode: tc.productCode,
        guide: buildFriendlyTankMappingGuide({
          productCode: tc.productCode,
          unmappedNozzleIds: tc.unmappedNozzleIds,
          sameProductTanks: activeTanks,
          effectiveRole,
          canOpenDispensersTab: canOpenDispensersTab && Boolean(onOpenDispenserSetup),
        }),
      });
    }
    return guides;
  }, [tankCalcs, activeTanks, effectiveRole, canOpenDispensersTab, onOpenDispenserSetup]);

  // Tanker Receipt Form State
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [tankerNumber, setTankerNumber] = useState('');
  const [supplierName, setSupplierName] = useState('HPCL Terminal');
  const [receiptQty, setReceiptQty] = useState('');
  const [receiptRemarks, setReceiptRemarks] = useState('');
  const [exceptionReason, setExceptionReason] = useState('');

  // Tank Dip Form State
  const [dipMm, setDipMm] = useState('');
  const [waterDipMm, setWaterDipMm] = useState('0');
  const [physicalDipLitres, setPhysicalDipLitres] = useState('');
  const [dipRemarks, setDipRemarks] = useState('');
  const [varianceReason, setVarianceReason] = useState('');

  // Stock Adjustment Form State (Owner/Admin/Super Admin)
  const [adjLitres, setAdjLitres] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [saving, setSaving] = useState(false);

  const existingDayDip = useMemo(
    () => tankDips.find((d) => d.tankId === selectedTank?.id && d.businessDate === businessDate) ?? null,
    [tankDips, selectedTank, businessDate]
  );

  const receiptValidation = useMemo(() => {
    if (!selectedTank || !receiptQty) return null;
    return validateTankerReceiptQuantity({
      quantityLitres: Number(receiptQty),
      tankCapacityLitres: selectedTank.capacityLitres,
      existingStockLitres: currentTankCalc?.closingBookStock ?? selectedTank.openingBookStock,
      businessDate,
      invoiceNumber: invoiceNumber || 'DRAFT',
      existingReceipts: tankerReceipts,
    });
  }, [selectedTank, receiptQty, currentTankCalc, businessDate, invoiceNumber, tankerReceipts]);

  const handlePostReceipt = async (e: React.FormEvent, asException = false) => {
    e.preventDefault();
    if (!selectedTank || !currentTankCalc) return;
    setSaving(true);
    try {
      const res = await postTankerReceipt({
        stationId,
        businessDate,
        tank: selectedTank,
        existingStockLitres: currentTankCalc.closingBookStock,
        existingReceipts: tankerReceipts,
        invoiceNumber,
        tankerNumber,
        supplierName,
        quantityLitres: Number(receiptQty),
        remarks: receiptRemarks,
        requestExceptionReview: asException,
        exceptionReason,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setInvoiceNumber('');
      setTankerNumber('');
      setReceiptQty('');
      setReceiptRemarks('');
      setExceptionReason('');
      notify(
        res.status === 'pending_exception_review' ? 'warning' : 'success',
        res.status === 'pending_exception_review'
          ? 'Tanker receipt flagged for EXCEPTIONAL REVIEW due to tank capacity limit. Not added to book stock until authorized.'
          : 'Tanker receipt submitted for supervisor approval.'
      );
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDip = async (targetStatus: 'draft' | 'submitted' | 'approved') => {
    if (!selectedTank || !currentTankCalc) return;
    const phys = Number(physicalDipLitres || existingDayDip?.physicalDipLitres || 0);
    setSaving(true);
    try {
      await saveTankDipEntry({
        existing: existingDayDip,
        stationId,
        businessDate,
        tank: selectedTank,
        dipMm: Number(dipMm || existingDayDip?.dipMm || 0),
        waterDipMm: Number(waterDipMm || existingDayDip?.waterDipMm || 0),
        openingBookStock: currentTankCalc.openingBookStock,
        tankerReceiptsLitres: currentTankCalc.tankerReceiptsLitres,
        meterSalesLitres: currentTankCalc.meterSalesLitres,
        approvedAdjustmentsLitres: currentTankCalc.approvedAdjustmentsLitres,
        closingBookStock: currentTankCalc.closingBookStock,
        physicalDipLitres: phys,
        targetStatus,
        recordedByName: userProfile.displayName,
        remarks: dipRemarks,
        varianceConfirmationReason: varianceReason,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify('success', `Tank dip saved as ${targetStatus.toUpperCase()}. Book stock remains unaffected by dip variance until an explicit approved Stock Adjustment is recorded.`);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCreateAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTank) return;
    setSaving(true);
    try {
      await createStockAdjustment({
        stationId,
        businessDate,
        tank: selectedTank,
        adjustmentLitres: Number(adjLitres),
        reason: adjReason,
        referenceDipId: existingDayDip?.id,
        approveImmediately: hasPermission(effectiveRole, 'approve.stockAdjustment'),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setAdjLitres('');
      setAdjReason('');
      notify('success', 'Audited stock adjustment recorded.');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  if (activeTanks.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center max-w-xl mx-auto">
        <Database className="w-8 h-8 text-slate-400 mx-auto mb-3" aria-hidden="true" />
        <h2 className="font-display text-base font-bold text-slate-900">No Fuel Tanks Configured</h2>
        <p className="mt-2 text-xs text-slate-600">
          Add underground MS &amp; HSD tanks with your station-configured capacities in Admin / Super Admin → Fuel Tanks.
        </p>
      </div>
    );
  }

  const tankChartData = useMemo(
    () =>
      tankCalcs.map((tc) => ({
        name: tc.tankName,
        Book: Math.max(0, Number(tc.closingBookStock || 0)),
        PhysicalDip: tc.physicalDipLitres !== null ? Math.max(0, Number(tc.physicalDipLitres)) : 0,
        Capacity: Math.max(0, Number(tc.tankCapacityLitres || 0)),
      })),
    [tankCalcs]
  );

  const totalBookStock = useMemo(
    () => tankCalcs.reduce((sum, t) => sum + Math.max(0, t.closingBookStock), 0),
    [tankCalcs]
  );
  const totalCapacity = useMemo(
    () => tankCalcs.reduce((sum, t) => sum + Math.max(0, t.tankCapacityLitres), 0),
    [tankCalcs]
  );

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Tank Depot Hero Banner */}
      <ScreenHeroBanner
        title={`Fuel Tank Stock, Dips & Tanker Receipts — ${formatDateDDMMYYYY(businessDate)}`}
        icon={Database}
        tone="sky"
        image="tanks"
        imageAlt="Stainless steel fuel storage depot tanks and gauges"
        subtitle={`${tankCalcs.length} active underground tank(s) · Total Book Stock: ${formatIndianNumber(totalBookStock, 0)} L of ${formatIndianNumber(totalCapacity, 0)} L capacity (${totalCapacity > 0 ? Math.round((totalBookStock / totalCapacity) * 100) : 0}% filled)`}
      />

      {/* Tank Stock vs Physical Dip Chart */}
      <ChartCard
        title="Tank Book Stock vs Physical Dip & Capacity (Litres)"
        subtitle="Compare live book inventory against physical dip measurements and total tank capacity"
        icon={BarChart3}
        tone="sky"
        heightClass="h-56"
        empty={tankChartData.length === 0}
        emptyMessage="Add active tanks in Super Admin → Fuel Tanks to visualize capacity and dip stock."
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={tankChartData} margin={{ top: 8, right: 16, left: 6, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k L`} />
            <Tooltip
              formatter={(val, name) => [`${formatIndianNumber(Number(val ?? 0), 2)} L`, String(name)]}
              contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
            />
            <Legend wrapperStyle={{ fontSize: '12px' }} />
            <Bar dataKey="Book" name="Book Stock" fill="#0284c7" radius={[5, 5, 0, 0]} maxBarSize={40} />
            <Bar dataKey="PhysicalDip" name="Physical Dip" fill="#10b981" radius={[5, 5, 0, 0]} maxBarSize={40} />
            <Bar dataKey="Capacity" name="Capacity" fill="#cbd5e1" radius={[5, 5, 0, 0]} maxBarSize={40} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* Friendly Non-Technical Tank-to-Nozzle Setup Helper (deduplicated per fuel type) */}
      {unmappedGuides.map(({ productCode, guide }) => (
        <section
          key={productCode}
          aria-label={guide.headline}
          className="rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/35 p-5 shadow-sm"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-amber-100 dark:bg-amber-900/60 border border-amber-300 dark:border-amber-700 flex items-center justify-center shrink-0 text-amber-800 dark:text-amber-300">
                <Link2 className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display text-sm sm:text-base font-bold text-amber-950 dark:text-amber-100">
                  {guide.headline}
                </h2>
                <p className="text-xs sm:text-sm text-amber-900/90 dark:text-amber-200/90 leading-relaxed max-w-3xl">
                  {guide.summary}
                </p>
              </div>
            </div>

            {guide.canFixDirectly && onOpenDispenserSetup && (
              <button
                type="button"
                onClick={onOpenDispenserSetup}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs sm:text-sm font-semibold shadow-sm shrink-0 transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                <span>{guide.actionButtonLabel}</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {guide.unmappedNozzles.length > 0 && (
            <div className="mt-4 pt-3 border-t border-amber-200/80 dark:border-amber-800/60">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300 mb-2">
                Nozzles waiting to be connected ({guide.unmappedNozzles.length})
              </div>
              <div className="flex flex-wrap gap-2">
                {guide.unmappedNozzles.map((nozzleLabel) => (
                  <span
                    key={nozzleLabel}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white dark:bg-slate-900/80 border border-amber-300/90 dark:border-amber-700/80 text-xs font-semibold text-slate-900 dark:text-amber-100"
                  >
                    <Fuel className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                    <span>{nozzleLabel}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {guide.canFixDirectly ? (
            <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              {guide.steps.map((step) => {
                const StepIcon =
                  step.icon === 'menu' ? SlidersHorizontal : step.icon === 'edit' ? Edit2 : Link2;
                return (
                  <div
                    key={step.number}
                    className="rounded-lg bg-white/90 dark:bg-slate-900/70 border border-amber-200/90 dark:border-amber-800/70 p-3 flex items-start gap-2.5"
                  >
                    <span className="w-6 h-6 rounded-full bg-amber-600 dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      {step.number}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900 dark:text-slate-100">
                        <StepIcon className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" aria-hidden="true" />
                        <span>{step.title}</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                        {step.detail}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="mt-4 rounded-lg bg-white/85 dark:bg-slate-900/65 border border-amber-200/90 dark:border-amber-800/70 p-3 flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-200">
              <Info className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{guide.nonAdminMessage}</span>
            </div>
          )}
        </section>
      ))}

      {/* Tank Stock Overview Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {tankCalcs.map((tc) => {
          const fillPct =
            tc.tankCapacityLitres > 0
              ? Math.min(100, Math.max(0, Math.round((tc.closingBookStock / tc.tankCapacityLitres) * 100)))
              : 0;
          const barColor =
            fillPct <= 15
              ? 'bg-rose-500'
              : tc.productCode === 'MS'
                ? 'bg-emerald-500'
                : 'bg-amber-500';
          return (
          <div
            key={tc.tankId}
            onClick={() => setSelectedTankId(tc.tankId)}
            className={`bg-white dark:bg-slate-900 border rounded-xl p-5 cursor-pointer transition-colors ${
              selectedTank?.id === tc.tankId ? 'border-slate-900 ring-1 ring-slate-900 dark:border-amber-400 dark:ring-amber-400' : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3 min-w-0">
                <IconBadge
                  icon={tc.productCode === 'MS' ? Fuel : Flame}
                  tone={tc.productCode === 'MS' ? 'emerald' : 'amber'}
                />
                <div className="min-w-0">
                  <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{tc.tankName}</h3>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Product: <strong className={tc.productCode === 'MS' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>{tc.productCode}</strong> · Capacity: <span className="font-num">{formatIndianNumber(tc.tankCapacityLitres, 0)} L</span>
                  </div>
                </div>
              </div>
              {tc.abnormalVariance && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-200 rounded">
                  <AlertTriangle className="w-3 h-3" /> Abnormal Variance
                </span>
              )}
            </div>

            {/* Visual Tank Fill Gauge Bar */}
            <div className="mt-3.5 space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-num">
                <span>Fill Level</span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">{fillPct}%</span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${barColor}`}
                  style={{ width: `${fillPct}%` }}
                />
              </div>
            </div>

            {tc.mappingError && (
              <div className="mt-3 px-3 py-2 rounded-md border border-amber-300/90 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-200 text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Link2 className="w-3.5 h-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
                  <span>
                    Meter sales paused until {tc.unmappedNozzleIds.length || 'the'}{' '}
                    {tc.productCode === 'MS' ? 'Petrol (MS)' : 'Diesel (HSD)'}{' '}
                    {tc.unmappedNozzleIds.length === 1 ? 'nozzle is' : 'nozzles are'} connected to a tank.
                  </span>
                </div>
                {(effectiveRole === 'super_admin' || effectiveRole === 'admin') &&
                  canOpenDispensersTab &&
                  onOpenDispenserSetup && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenDispenserSetup();
                      }}
                      className="shrink-0 inline-flex items-center gap-1 font-semibold text-amber-800 dark:text-amber-300 hover:underline cursor-pointer"
                    >
                      <span>Link</span>
                      <ArrowRight className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}
              </div>
            )}

            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <div className="text-slate-500">Opening Book</div>
                <div className="font-num font-semibold text-slate-900">{formatIndianNumber(tc.openingBookStock, 2)} L</div>
              </div>
              <div>
                <div className="text-slate-500">+ Receipts</div>
                <div className="font-num font-semibold text-emerald-700">+{formatIndianNumber(tc.tankerReceiptsLitres, 2)} L</div>
              </div>
              <div>
                <div className="text-slate-500">− Meter Sales</div>
                <div className="font-num font-semibold text-amber-700">−{formatIndianNumber(tc.meterSalesLitres, 2)} L</div>
              </div>
              <div>
                <div className="text-slate-500">Closing Book</div>
                <div className="font-num font-bold text-slate-900">{formatIndianNumber(tc.closingBookStock, 2)} L</div>
              </div>
            </div>

            <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
              <span>
                Physical Dip:{' '}
                <strong className="font-num">
                  {tc.physicalDipLitres !== null ? `${formatIndianNumber(tc.physicalDipLitres, 2)} L` : 'Not recorded'}
                </strong>
              </span>
              <span>
                Stock Variance:{' '}
                <strong
                  className={`font-num ${
                    tc.stockVarianceLitres === null
                      ? 'text-slate-500'
                      : Math.abs(tc.stockVarianceLitres) < 1
                      ? 'text-emerald-700'
                      : 'text-red-700'
                  }`}
                >
                  {tc.stockVarianceLitres !== null
                    ? `${tc.stockVarianceLitres > 0 ? '+' : ''}${formatIndianNumber(tc.stockVarianceLitres, 2)} L`
                    : '—'}
                </strong>
              </span>
            </div>
          </div>
          );
        })}
      </div>

      {/* Tanker Receipt + Tank Dip Forms */}
      {selectedTank && currentTankCalc && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          {/* Tanker Receipt Form */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-slate-700" aria-hidden="true" />
              <h3 className="font-display text-sm font-bold text-slate-900">
                Post Tanker Receipt — {selectedTank.name}
              </h3>
            </div>
            <form onSubmit={(e) => void handlePostReceipt(e, false)} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Invoice / Challan Ref *</label>
                  <input
                    type="text"
                    required
                    value={invoiceNumber}
                    onChange={(e) => setInvoiceNumber(e.target.value)}
                    placeholder="INV-2026-001"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-num"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Quantity (Litres) *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={receiptQty}
                    onChange={(e) => setReceiptQty(e.target.value)}
                    placeholder="e.g., 12000"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-num"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Tanker Vehicle No.</label>
                  <input
                    type="text"
                    value={tankerNumber}
                    onChange={(e) => setTankerNumber(e.target.value)}
                    placeholder="TN-01-AB-1234"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-num"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Supplier / Depot</label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              {receiptValidation && (receiptValidation.blocked || receiptValidation.requiresExceptionReview) && (
                <div className="p-3.5 rounded-md border border-red-300 bg-red-50 text-red-900 space-y-2">
                  <div className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-red-700" />
                    Tank Capacity Validation Alert (Auto-Acceptance Blocked)
                  </div>
                  <div className="grid grid-cols-2 gap-1 font-num text-[11px]">
                    <div>Entered Quantity: {formatIndianNumber(receiptValidation.enteredQuantity, 2)} L</div>
                    <div>Tank Capacity: {formatIndianNumber(receiptValidation.tankCapacity, 2)} L</div>
                    <div>Existing Stock: {formatIndianNumber(receiptValidation.existingStock, 2)} L</div>
                    <div>Expected Stock: {formatIndianNumber(receiptValidation.expectedStock, 2)} L</div>
                    <div className="col-span-2 text-red-800 font-semibold">
                      Excess over capacity: +{formatIndianNumber(receiptValidation.excessOverCapacity, 2)} L
                    </div>
                  </div>
                  {receiptValidation.errors.map((err, i) => (
                    <div key={i}>{err}</div>
                  ))}
                  {receiptValidation.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                  <input
                    type="text"
                    value={exceptionReason}
                    onChange={(e) => setExceptionReason(e.target.value)}
                    placeholder="Mandatory reason to submit for Owner/Super Admin exceptional review"
                    className="w-full px-2.5 py-1.5 bg-white border border-red-300 rounded"
                  />
                  <button
                    type="button"
                    disabled={saving || exceptionReason.trim().length < 5}
                    onClick={(e) => void handlePostReceipt(e, true)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 rounded hover:bg-red-800 disabled:opacity-50"
                  >
                    Route to Exceptional Review (Requires Owner/Admin Approval)
                  </button>
                </div>
              )}

              <input
                type="text"
                value={receiptRemarks}
                onChange={(e) => setReceiptRemarks(e.target.value)}
                placeholder="Decanting remarks / density check"
                className="w-full px-3 py-2 border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                disabled={
                  saving ||
                  Boolean(receiptValidation?.blocked) ||
                  Boolean(receiptValidation?.requiresExceptionReview)
                }
                title={
                  receiptValidation?.requiresExceptionReview
                    ? 'Tank capacity exceeded — use the Route to Exceptional Review button above with a mandatory reason.'
                    : undefined
                }
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Submit Tanker Receipt
              </button>
            </form>
          </div>

          {/* Tank Dip Lifecycle Form */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-slate-900">
                Daily Tank Dip — {selectedTank.name} ({formatDateDDMMYYYY(businessDate)})
              </h3>
              {existingDayDip && (
                <span className="text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-800">
                  {existingDayDip.status.toUpperCase()}
                </span>
              )}
            </div>

            {existingDayDip?.status === 'approved' ? (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900 flex items-start gap-2">
                <Lock className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  Approved Tank Dip ({formatIndianNumber(existingDayDip.physicalDipLitres, 2)} L; Variance {formatIndianNumber(existingDayDip.stockVarianceLitres, 2)} L) is immutable. To adjust book stock, record an audited Stock Adjustment below.
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Dip (mm)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={dipMm}
                      onChange={(e) => setDipMm(e.target.value)}
                      placeholder={String(existingDayDip?.dipMm ?? '')}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Water Dip (mm)</label>
                    <input
                      type="number"
                      step="0.1"
                      value={waterDipMm}
                      onChange={(e) => setWaterDipMm(e.target.value)}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Physical Dip (L) *</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={physicalDipLitres}
                      onChange={(e) => setPhysicalDipLitres(e.target.value)}
                      placeholder={String(existingDayDip?.physicalDipLitres ?? currentTankCalc.closingBookStock)}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
                    />
                  </div>
                </div>

                <input
                  type="text"
                  value={varianceReason}
                  onChange={(e) => setVarianceReason(e.target.value)}
                  placeholder="Variance confirmation / exception reason (mandatory if abnormal or > capacity)"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  value={dipRemarks}
                  onChange={(e) => setDipRemarks(e.target.value)}
                  placeholder="Dip stick remarks / temperature"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    disabled={saving || existingDayDip?.status === 'submitted'}
                    onClick={() => void handleSaveDip('draft')}
                    className="px-3 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-md disabled:opacity-40"
                  >
                    Save Draft
                  </button>
                  <button
                    type="button"
                    disabled={saving || existingDayDip?.status === 'submitted'}
                    onClick={() => void handleSaveDip('submitted')}
                    className="px-3 py-2 font-semibold text-white bg-slate-900 rounded-md disabled:opacity-40"
                  >
                    Submit Dip
                  </button>
                  {existingDayDip?.status === 'submitted' &&
                    canApproveSubmittedRecord(effectiveRole, userProfile.uid, existingDayDip.createdBy, 'approve.tankDip') && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveDip('approved')}
                        className="inline-flex items-center gap-1 px-3 py-2 font-semibold text-white bg-emerald-700 rounded-md"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve &amp; Lock Dip
                      </button>
                    )}
                </div>
              </div>
            )}

            {/* Authorized Stock Adjustment Form */}
            {hasPermission(effectiveRole, 'adjustment.stock') && (
              <form onSubmit={handleCreateAdjustment} className="pt-4 border-t border-slate-200 space-y-2.5 text-xs">
                <div className="font-semibold text-slate-900">Record Approved Book Stock Adjustment (Owner / Admin / Super Admin)</div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={adjLitres}
                    onChange={(e) => setAdjLitres(e.target.value)}
                    placeholder="+/- Litres"
                    className="px-2.5 py-1.5 border border-slate-300 rounded font-num"
                  />
                  <input
                    type="text"
                    required
                    value={adjReason}
                    onChange={(e) => setAdjReason(e.target.value)}
                    placeholder="Mandatory audit reason (min 5 chars)"
                    className="col-span-2 px-2.5 py-1.5 border border-slate-300 rounded"
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3 py-1.5 font-semibold text-white bg-amber-700 rounded hover:bg-amber-800"
                >
                  Post Audited Stock Adjustment
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Pending Tanker Receipts Queue */}
      {(() => {
        const rq = receiptSearch.trim().toLowerCase();
        const filteredReceipts = tankerReceipts.filter((r) => {
          if (receiptStatusFilter !== 'all' && r.status !== receiptStatusFilter) return false;
          if (!rq) return true;
          return (
            (r.invoiceNumber || '').toLowerCase().includes(rq) ||
            (r.tankName || '').toLowerCase().includes(rq) ||
            (r.productCode || '').toLowerCase().includes(rq) ||
            (r.businessDate || '').toLowerCase().includes(rq)
          );
        });
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Tanker Receipts Register ({filteredReceipts.length} / {tankerReceipts.length})
              </h3>
              {tankerReceipts.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={receiptSearch}
                    onChange={(e) => setReceiptSearch(e.target.value)}
                    placeholder="Filter invoice, tank, date..."
                    className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-44"
                  />
                  <select
                    value={receiptStatusFilter}
                    onChange={(e) => setReceiptStatusFilter(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="all">All Statuses</option>
                    <option value="submitted">Submitted</option>
                    <option value="pending_exception_review">Exception Review</option>
                    <option value="approved">Approved</option>
                    <option value="rejected">Rejected</option>
                  </select>
                </div>
              )}
            </div>
            {tankerReceipts.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 text-center">No tanker receipts recorded yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-3">Invoice</th>
                      <th className="py-2.5 px-3">Tank</th>
                      <th className="py-2.5 px-3 text-right">Quantity (L)</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-4 text-right">Review</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredReceipts.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-500">
                          No tanker receipts match the current filter.
                        </td>
                      </tr>
                    ) : (
                      filteredReceipts.slice(0, 50).map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/70">
                          <td className="py-2 px-4 font-num">{formatDateDDMMYYYY(r.businessDate)}</td>
                          <td className="py-2 px-3 font-num font-medium">{r.invoiceNumber}</td>
                          <td className="py-2 px-3">{r.tankName} ({r.productCode})</td>
                          <td className="py-2 px-3 text-right font-num font-semibold">{formatIndianNumber(r.quantityLitres, 2)}</td>
                          <td className="py-2 px-3">
                            <span className={r.capacityExceeded ? 'text-red-700 font-semibold' : 'text-slate-700'}>
                              {r.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="py-2 px-4 text-right space-x-2">
                            {(r.status === 'submitted' || r.status === 'pending_exception_review') &&
                              hasPermission(effectiveRole, 'approve.tankerReceipt') && (
                                <>
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() =>
                                      void approveTankerReceipt({
                                        receipt: r,
                                        decision: 'approved',
                                        reason: 'Verified against invoice & tank dip',
                                        actorUid: userProfile.uid,
                                        actorName: userProfile.displayName,
                                        actorRole: effectiveRole,
                                      })
                                        .then(() => onDataChanged())
                                        .then(() => notify('success', `Approved tanker receipt ${r.invoiceNumber}.`))
                                        .catch((err) => notify('error', parseFriendlyError(err)))
                                    }
                                    className="text-emerald-700 font-semibold underline"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={saving}
                                    onClick={() =>
                                      void approveTankerReceipt({
                                        receipt: r,
                                        decision: 'rejected',
                                        reason: 'Rejected during supervisor review',
                                        actorUid: userProfile.uid,
                                        actorName: userProfile.displayName,
                                        actorRole: effectiveRole,
                                      })
                                        .then(() => onDataChanged())
                                        .then(() => notify('warning', `Rejected tanker receipt ${r.invoiceNumber}.`))
                                        .catch((err) => notify('error', parseFriendlyError(err)))
                                    }
                                    className="text-red-700 font-semibold underline"
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
};
