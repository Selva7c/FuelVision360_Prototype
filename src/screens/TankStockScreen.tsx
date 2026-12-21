import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Database, Lock, Plus, ShieldAlert, Truck } from 'lucide-react';
import { ScreenToastBar } from '../components/ScreenToastBar';
import { useScreenToast } from '../context/ToastContext';
import { parseFriendlyError } from '../firebase';
import { canApproveSubmittedRecord, hasPermission } from '../security/rbac';
import {
  approveTankerReceipt,
  createStockAdjustment,
  postTankerReceipt,
  saveTankDipEntry,
} from '../services/extendedModulesService';
import type {
  MasterDataBundle,
  RetailNozzleReading,
  StockAdjustment,
  TankDip,
  TankerReceipt,
  UserProfile,
  UserRole,
} from '../types/models';
import {
  calculateTankBookAndVariance,
  validateTankerReceiptQuantity,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatIndianNumber } from '../utils/formatting';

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
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('tankStock');
  const activeTanks = useMemo(() => masterData.tanks.filter((t) => t.active), [masterData.tanks]);
  const [selectedTankId, setSelectedTankId] = useState<string>(activeTanks[0]?.id || '');
  const selectedTank = useMemo(
    () => activeTanks.find((t) => t.id === selectedTankId) ?? activeTanks[0] ?? null,
    [activeTanks, selectedTankId]
  );

  const tankCalcs = useMemo(() => {
    return activeTanks.map((tank) => {
      const sameProductCount = activeTanks.filter((t) => t.productCode === tank.productCode).length;
      return calculateTankBookAndVariance({
        tank,
        businessDate,
        tankerReceipts,
        readings,
        stockAdjustments,
        tankDips,
        totalTanksForProduct: sameProductCount,
      });
    });
  }, [activeTanks, businessDate, tankerReceipts, readings, stockAdjustments, tankDips]);

  const currentTankCalc = useMemo(
    () => tankCalcs.find((c) => c.tankId === selectedTank?.id) ?? null,
    [tankCalcs, selectedTank]
  );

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
          Add underground MS &amp; HSD tanks (with configured capacities, e.g., 20,000 L) in Admin / Super Admin → Fuel Tanks.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Tank Stock Overview Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {tankCalcs.map((tc) => (
          <div
            key={tc.tankId}
            onClick={() => setSelectedTankId(tc.tankId)}
            className={`bg-white border rounded-lg p-5 cursor-pointer transition-colors ${
              selectedTank?.id === tc.tankId ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-200 hover:border-slate-400'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900">{tc.tankName}</h3>
                <div className="text-xs text-slate-500">
                  Product: <strong className={tc.productCode === 'MS' ? 'text-emerald-700' : 'text-amber-700'}>{tc.productCode}</strong> · Capacity: <span className="font-num">{formatIndianNumber(tc.tankCapacityLitres, 0)} L</span>
                </div>
              </div>
              {tc.abnormalVariance && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-red-100 text-red-800 rounded">
                  <AlertTriangle className="w-3 h-3" /> Abnormal Variance
                </span>
              )}
            </div>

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
        ))}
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
                disabled={saving || Boolean(receiptValidation?.blocked)}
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
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Tanker Receipts Register ({tankerReceipts.length})
          </h3>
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
                {tankerReceipts.slice(0, 30).map((r) => (
                  <tr key={r.id}>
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
