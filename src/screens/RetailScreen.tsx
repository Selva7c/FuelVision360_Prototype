import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Lock,
  Plus,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { parseFriendlyError } from '../firebase';
import {
  deleteRetailShift,
  saveRetailShiftEntry,
  type RetailReadingDraftInput,
} from '../services/firestoreService';
import type {
  MasterDataBundle,
  RetailNozzleReading,
  RetailStatus,
  RetailTransaction,
  UserProfile,
} from '../types/models';
import {
  aggregateRetailReadings,
  calculateNozzleReading,
  resolveEffectiveRate,
} from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatIndianNumber, formatTimestampIST } from '../utils/formatting';

interface DraftRow {
  localId: string;
  readingId?: string;
  nozzleId: string;
  dispenserId: string;
  dispenserName: string;
  nozzleNumber: string;
  productCode: 'MS' | 'HSD';
  openingReading: string;
  closingReading: string;
  testingQty: string;
  sellingRate: string;
}

interface RetailScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  userProfile: UserProfile;
  isSuperAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

export const RetailScreen: React.FC<RetailScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  transactions,
  readings,
  userProfile,
  isSuperAdmin,
  onDataChanged,
}) => {
  const activeShifts = useMemo(() => masterData.shifts.filter((s) => s.active), [masterData.shifts]);
  const activeNozzles = useMemo(() => {
    const enabledCodes = new Set(masterData.fuelProducts.filter((p) => p.active).map((p) => p.code));
    return masterData.nozzles.filter((n) => n.active && enabledCodes.has(n.productCode));
  }, [masterData.nozzles, masterData.fuelProducts]);

  const dateTransactions = useMemo(
    () => transactions.filter((t) => t.businessDate === businessDate),
    [transactions, businessDate]
  );

  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [shiftId, setShiftId] = useState<string>('');
  const [operatorName, setOperatorName] = useState<string>(userProfile.displayName);
  const [remarks, setRemarks] = useState<string>('');
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    mode: 'submit' | 'approve' | 'delete';
  } | null>(null);

  const selectedTx = useMemo(
    () => dateTransactions.find((t) => t.id === selectedTxId) ?? null,
    [dateTransactions, selectedTxId]
  );

  const isLocked = Boolean(
    selectedTx && (selectedTx.status === 'submitted' || selectedTx.status === 'approved') && !isSuperAdmin
  );

  // Build default rows using latest historical closing readings as opening readings
  const buildDefaultRows = (): DraftRow[] => {
    const productMap = new Map(masterData.fuelProducts.map((p) => [p.code, p]));
    return activeNozzles.map((noz) => {
      const priorReadings = readings
        .filter((r) => r.nozzleId === noz.id && r.businessDate <= businessDate)
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate));
      const suggestedOpening = priorReadings.length > 0 ? priorReadings[0].closingReading : 0;
      const fallbackRate = productMap.get(noz.productCode)?.currentRate ?? 0;
      const effectiveRate = resolveEffectiveRate(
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
        productCode: noz.productCode,
        openingReading: String(suggestedOpening),
        closingReading: String(suggestedOpening),
        testingQty: '0',
        sellingRate: String(effectiveRate),
      };
    });
  };

  // Load existing shift or reset form when date / selection changes
  useEffect(() => {
    setFeedback(null);
    if (selectedTx) {
      setShiftId(selectedTx.shiftId);
      setOperatorName(selectedTx.operatorName);
      setRemarks(selectedTx.remarks || '');
      const txReadings = readings.filter((r) => r.transactionId === selectedTx.id);
      setRows(
        txReadings.map((r) => ({
          localId: r.id,
          readingId: r.id,
          nozzleId: r.nozzleId,
          dispenserId: r.dispenserId,
          dispenserName: r.dispenserName,
          nozzleNumber: r.nozzleNumber,
          productCode: r.productCode,
          openingReading: String(r.openingReading),
          closingReading: String(r.closingReading),
          testingQty: String(r.testingQty),
          sellingRate: String(r.sellingRate),
        }))
      );
    } else {
      const usedShiftIds = new Set(dateTransactions.map((t) => t.shiftId));
      const nextShift = activeShifts.find((s) => !usedShiftIds.has(s.id)) ?? activeShifts[0];
      setShiftId(nextShift?.id || '');
      setOperatorName(userProfile.displayName);
      setRemarks('');
      setRows(buildDefaultRows());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessDate, selectedTxId, masterData.nozzles.length, activeShifts.length]);

  // Reset selected shift when switching business date
  useEffect(() => {
    const firstForDate = transactions.find((t) => t.businessDate === businessDate);
    setSelectedTxId(firstForDate ? firstForDate.id : null);
  }, [businessDate, transactions]);

  const evaluatedRows = useMemo(() => {
    return rows.map((row) => {
      const opening = Number(row.openingReading);
      const closing = Number(row.closingReading);
      const testing = Number(row.testingQty);
      const rate = Number(row.sellingRate);
      const calc = calculateNozzleReading({
        openingReading: opening,
        closingReading: closing,
        testingQty: testing,
        sellingRate: rate,
      });
      return { row, calc };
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
    if (!operatorName.trim()) errs.push('Operator name is required.');
    if (rows.length === 0) errs.push('Add at least one nozzle reading row.');
    evaluatedRows.forEach((item, idx) => {
      item.calc.errors.forEach((e) => {
        errs.push(`Row ${idx + 1} (${item.row.nozzleNumber}): ${e}`);
      });
    });
    return errs;
  }, [shiftId, operatorName, rows.length, evaluatedRows]);

  const handleRowChange = (localId: string, field: keyof DraftRow, value: string) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.localId !== localId) return r;
        if (field === 'nozzleId') {
          const found = activeNozzles.find((n) => n.id === value);
          if (!found) return r;
          const productMap = new Map(masterData.fuelProducts.map((p) => [p.code, p]));
          const rate = resolveEffectiveRate(
            found.productCode,
            businessDate,
            masterData.rateHistory,
            productMap.get(found.productCode)?.currentRate ?? 0
          );
          return {
            ...r,
            nozzleId: found.id,
            dispenserId: found.dispenserId,
            dispenserName: found.dispenserName,
            nozzleNumber: found.nozzleNumber,
            productCode: found.productCode,
            sellingRate: String(rate),
          };
        }
        return { ...r, [field]: value };
      })
    );
  };

  const handleAddRow = () => {
    const fallbackNozzle = activeNozzles[0];
    if (!fallbackNozzle) return;
    const productMap = new Map(masterData.fuelProducts.map((p) => [p.code, p]));
    const rate = resolveEffectiveRate(
      fallbackNozzle.productCode,
      businessDate,
      masterData.rateHistory,
      productMap.get(fallbackNozzle.productCode)?.currentRate ?? 0
    );
    setRows((prev) => [
      ...prev,
      {
        localId: `row_extra_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        nozzleId: fallbackNozzle.id,
        dispenserId: fallbackNozzle.dispenserId,
        dispenserName: fallbackNozzle.dispenserName,
        nozzleNumber: fallbackNozzle.nozzleNumber,
        productCode: fallbackNozzle.productCode,
        openingReading: '0',
        closingReading: '0',
        testingQty: '0',
        sellingRate: String(rate),
      },
    ]);
  };

  const handleRemoveRow = (localId: string) => {
    setRows((prev) => prev.filter((r) => r.localId !== localId));
  };

  const persistShift = async (targetStatus: RetailStatus) => {
    setFeedback(null);
    if (validationErrors.length > 0) {
      setFeedback({ type: 'error', text: validationErrors[0] });
      return;
    }

    // Prevent accidental duplicate shift for same date when creating new
    if (!selectedTx) {
      const duplicate = dateTransactions.find((t) => t.shiftId === shiftId);
      if (duplicate) {
        setFeedback({
          type: 'error',
          text: `A retail entry for ${duplicate.shiftName} already exists on ${formatDateDDMMYYYY(businessDate)}. Select it above to edit instead of creating a duplicate.`,
        });
        return;
      }
    }

    const shiftObj = masterData.shifts.find((s) => s.id === shiftId);
    if (!shiftObj) {
      setFeedback({ type: 'error', text: 'Selected shift not found in station configuration.' });
      return;
    }

    const readingPayload: RetailReadingDraftInput[] = evaluatedRows.map(({ row, calc }) => ({
      id: row.readingId,
      dispenserId: row.dispenserId,
      dispenserName: row.dispenserName,
      nozzleId: row.nozzleId,
      nozzleNumber: row.nozzleNumber,
      productCode: row.productCode,
      openingReading: Number(row.openingReading),
      closingReading: Number(row.closingReading),
      testingQty: Number(row.testingQty),
      netLitres: calc.netLitres,
      sellingRate: Number(row.sellingRate),
      salesAmount: calc.salesAmount,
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
        operatorName: operatorName.trim(),
        status: targetStatus,
        remarks,
        totals: liveTotals,
        readings: readingPayload,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
      });
      await onDataChanged();
      setSelectedTxId(savedTxId);
      setFeedback({
        type: 'success',
        text:
          targetStatus === 'draft'
            ? 'Retail shift saved as Draft in Firestore.'
            : targetStatus === 'approved'
            ? 'Retail shift approved and locked.'
            : 'Retail shift submitted to Firestore. Submitted entries are protected from silent edits.',
      });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
    } finally {
      setSaving(false);
      setConfirmAction(null);
    }
  };

  const handleDeleteShift = async () => {
    if (!selectedTx) return;
    setSaving(true);
    setFeedback(null);
    try {
      const rIds = readings.filter((r) => r.transactionId === selectedTx.id).map((r) => r.id);
      await deleteRetailShift(selectedTx, rIds, userProfile.uid, userProfile.displayName);
      setSelectedTxId(null);
      await onDataChanged();
      setFeedback({ type: 'success', text: 'Retail shift entry deleted.' });
    } catch (err) {
      setFeedback({ type: 'error', text: parseFriendlyError(err) });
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
          Configure at least one active Fuel Product (MS/HSD), Dispenser, Nozzle, and Shift in Super Admin Configuration before recording retail meter readings.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Shift Selector Strip for Business Date */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Combined MS &amp; HSD Sales — {formatDateDDMMYYYY(businessDate)}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Net Litres = Closing Reading − Opening Reading − Testing Quantity · Sales Amount = Net Litres × Selling Rate
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedTxId(null);
              setFeedback(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            New Shift Entry
          </button>
        </div>

        {dateTransactions.length > 0 && (
          <div className="mt-4 pt-4 border-t border-slate-200">
            <div className="text-xs font-medium text-slate-600 mb-2">
              Saved Shifts for {formatDateDDMMYYYY(businessDate)}
            </div>
            <div className="flex flex-wrap gap-2">
              {dateTransactions.map((tx) => {
                const active = tx.id === selectedTxId;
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
                    <div className="font-semibold">{tx.shiftName}</div>
                    <div className={`font-num mt-0.5 ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                      {formatINR(tx.totalAmount)} · {tx.status.toUpperCase()}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`p-3.5 rounded-md border flex items-start gap-2.5 text-sm ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {isLocked && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 flex items-start gap-2.5 text-sm text-amber-900">
          <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
          <span>
            This shift is <strong>{selectedTx?.status.toUpperCase()}</strong> and locked for Operator accounts. Contact Super Admin if an audited correction is required.
          </span>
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
              disabled={isLocked || Boolean(selectedTx)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-100"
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
              Shift Operator / Staff
            </label>
            <input
              id="retail-operator"
              type="text"
              value={operatorName}
              onChange={(e) => setOperatorName(e.target.value)}
              disabled={isLocked}
              placeholder="Operator full name"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-100"
            />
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
              disabled={isLocked}
              placeholder="e.g., Tanker decanting completed, meter seal verified"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 disabled:bg-slate-100"
            />
          </div>
        </div>

        {selectedTx && (
          <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
            <span>
              Status: <strong className="text-slate-900">{selectedTx.status.toUpperCase()}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>Created: {formatTimestampIST(selectedTx.createdAt)}</span>
            <span aria-hidden="true">·</span>
            <span>Last Updated: {formatTimestampIST(selectedTx.updatedAt)}</span>
          </div>
        )}
      </div>

      {/* Combined MS & HSD Nozzle Meter Readings Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Nozzle-Wise Meter Readings (MS &amp; HSD Combined)
          </h3>
          {!isLocked && (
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
          <table className="w-full text-left border-collapse min-w-[920px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">Dispenser &amp; Nozzle</th>
                <th className="py-3 px-3">Product</th>
                <th className="py-3 px-3 text-right">Opening Meter</th>
                <th className="py-3 px-3 text-right">Closing Meter</th>
                <th className="py-3 px-3 text-right">Testing (L)</th>
                <th className="py-3 px-3 text-right">Net Litres</th>
                <th className="py-3 px-3 text-right">Rate (₹/L)</th>
                <th className="py-3 px-4 text-right">Sales Amount (₹)</th>
                {!isLocked && <th className="py-3 px-3 text-center w-12">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {evaluatedRows.map(({ row, calc }) => {
                const hasError = calc.errors.length > 0;
                return (
                  <tr
                    key={row.localId}
                    className={hasError ? 'bg-red-50/40' : 'hover:bg-slate-50/60'}
                  >
                    <td className="py-2.5 px-4">
                      <select
                        aria-label={`Select nozzle for ${row.nozzleNumber}`}
                        value={row.nozzleId}
                        disabled={isLocked}
                        onChange={(e) => handleRowChange(row.localId, 'nozzleId', e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-slate-900 disabled:bg-slate-100"
                      >
                        {activeNozzles.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.dispenserName} — {n.nozzleNumber}
                          </option>
                        ))}
                      </select>
                      {hasError && (
                        <div className="mt-1 text-xs text-red-700">{calc.errors[0]}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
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
                        disabled={isLocked}
                        onChange={(e) => handleRowChange(row.localId, 'openingReading', e.target.value)}
                        className="w-28 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border border-slate-300 rounded focus:outline-none focus:border-slate-900 disabled:bg-slate-100"
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        aria-label={`Closing reading for ${row.nozzleNumber}`}
                        value={row.closingReading}
                        disabled={isLocked}
                        onChange={(e) => handleRowChange(row.localId, 'closingReading', e.target.value)}
                        className={`w-28 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border rounded focus:outline-none disabled:bg-slate-100 ${
                          hasError ? 'border-red-400 focus:border-red-600' : 'border-slate-300 focus:border-slate-900'
                        }`}
                      />
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        aria-label={`Testing quantity for ${row.nozzleNumber}`}
                        value={row.testingQty}
                        disabled={isLocked}
                        onChange={(e) => handleRowChange(row.localId, 'testingQty', e.target.value)}
                        className="w-20 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border border-slate-300 rounded focus:outline-none focus:border-slate-900 disabled:bg-slate-100"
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
                        disabled={isLocked || !isSuperAdmin}
                        title={isSuperAdmin ? 'Editable by Super Admin' : 'Auto-populated from Super Admin Fuel Rates'}
                        onChange={(e) => handleRowChange(row.localId, 'sellingRate', e.target.value)}
                        className="w-24 ml-auto block text-right font-num text-xs px-2 py-1.5 bg-white border border-slate-300 rounded focus:outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-600"
                      />
                    </td>
                    <td className="py-2.5 px-4 text-right font-num text-xs font-semibold text-slate-900 whitespace-nowrap">
                      {formatINR(calc.salesAmount)}
                    </td>
                    {!isLocked && (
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
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Automatic MS, HSD & Combined Totals Footer */}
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

        {/* Action Bar */}
        {!isLocked && (
          <div className="px-5 py-4 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
            <div>
              {selectedTx && (selectedTx.status === 'draft' || isSuperAdmin) && (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ mode: 'delete' })}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Delete Shift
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
                Save Draft
              </button>

              <button
                type="button"
                onClick={() => setConfirmAction({ mode: 'submit' })}
                disabled={saving || validationErrors.length > 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                {selectedTx?.status === 'submitted' ? 'Update Submitted Entry' : 'Submit Shift'}
              </button>

              {isSuperAdmin && selectedTx && selectedTx.status !== 'approved' && (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ mode: 'approve' })}
                  disabled={saving || validationErrors.length > 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Approve &amp; Lock
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.mode === 'delete'
            ? 'Delete Retail Shift Entry?'
            : confirmAction?.mode === 'approve'
            ? 'Approve and Lock Retail Shift?'
            : 'Submit Retail Shift Readings?'
        }
        description={
          confirmAction?.mode === 'delete'
            ? 'This permanently removes the shift header and all linked nozzle readings from Firestore. An audit log entry will be recorded.'
            : confirmAction?.mode === 'approve'
            ? `Approve ${formatINR(liveTotals.totalAmount)} (${formatIndianNumber(liveTotals.totalLitres, 2)} L) for ${formatDateDDMMYYYY(businessDate)}? Operators will not be able to edit approved records.`
            : `Submit ${formatINR(liveTotals.totalAmount)} (${formatIndianNumber(liveTotals.totalLitres, 2)} L) for ${formatDateDDMMYYYY(businessDate)}? Once submitted, Operators cannot modify this shift.`
        }
        confirmLabel={
          confirmAction?.mode === 'delete'
            ? 'Delete Permanently'
            : confirmAction?.mode === 'approve'
            ? 'Approve Shift'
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
    </div>
  );
};
