import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  BarChart3,
  CheckCircle2,
  Droplets,
  Edit2,
  Gauge,
  Lock,
  Plus,
  Wallet,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ScreenToastBar, useScreenToast } from '../components/AppShell';
import { ChartCard, ColorfulStatCard, ScreenHeroBanner } from '../components/ScreenVisuals';
import { parseFriendlyError } from '../firebase';
import { canEditProtectedField, hasPermission } from '../utils/calculations';
import { save2TMeterReading, saveLubricantTransaction } from '../services/firestoreService';
import type {
  Lubricant2TMeterReading,
  LubricantTransaction,
  MasterDataBundle,
  UserProfile,
  UserRole,
} from '../types/models';
import { calculateLubricantsSummary } from '../utils/calculations';
import { formatDateDDMMYYYY, formatINR, formatIndianNumber } from '../utils/formatting';

interface LubricantsScreenProps {
  stationId: string;
  businessDate: string;
  masterData: MasterDataBundle;
  lubricantTransactions: LubricantTransaction[];
  lubricant2TReadings: Lubricant2TMeterReading[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
}

export const LubricantsScreen: React.FC<LubricantsScreenProps> = ({
  stationId,
  businessDate,
  masterData,
  lubricantTransactions,
  lubricant2TReadings,
  userProfile,
  effectiveRole,
  onDataChanged,
}) => {
  const { toasts, notify, dismiss } = useScreenToast('lubricants');
  const canEditRate = canEditProtectedField(effectiveRole, 'lubricant_unit_rate');
  const canApprove = hasPermission(effectiveRole, 'approve.lubricantEntry');

  const [skuSearch, setSkuSearch] = useState('');
  const [txSearch, setTxSearch] = useState('');
  const [txTypeFilter, setTxTypeFilter] = useState<string>('all');

  const activeProducts = useMemo(
    () => masterData.lubricantProducts.filter((p) => p.active),
    [masterData.lubricantProducts]
  );

  const summary = useMemo(
    () =>
      calculateLubricantsSummary({
        products: masterData.lubricantProducts,
        transactions: lubricantTransactions,
        twoTReadings: lubricant2TReadings,
        businessDate,
      }),
    [masterData.lubricantProducts, lubricantTransactions, lubricant2TReadings, businessDate]
  );

  // SKU Transaction Form — Strictly avoids stale defaults like HP Koolgard / ₹295!
  const [editingTx, setEditingTx] = useState<LubricantTransaction | null>(null);
  const [productId, setProductId] = useState<string>('');
  const [entryType, setEntryType] = useState<LubricantTransaction['entryType']>('sale');
  const [quantity, setQuantity] = useState('');
  const [unitRate, setUnitRate] = useState('');
  const [paymentChannel, setPaymentChannel] = useState<LubricantTransaction['paymentChannel']>('cash');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [remarks, setRemarks] = useState('');

  // 2T Machine 1 Meter Form
  const [m2tOpening, setM2tOpening] = useState('');
  const [m2tClosing, setM2tClosing] = useState('');
  const [m2tTesting, setM2tTesting] = useState('0');
  const [m2tRate, setM2tRate] = useState('');
  const [m2tChannel, setM2tChannel] = useState<Lubricant2TMeterReading['paymentChannel']>('cash');
  const [m2tRemarks, setM2tRemarks] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedProduct = useMemo(
    () => masterData.lubricantProducts.find((p) => p.id === productId) ?? null,
    [masterData.lubricantProducts, productId]
  );

  const resetTxForm = () => {
    setEditingTx(null);
    setProductId('');
    setEntryType('sale');
    setQuantity('');
    setUnitRate('');
    setPaymentChannel('cash');
    setInvoiceRef('');
    setRemarks('');
  };

  // Load ACTUAL stored product, rate, and values on edit — NEVER override with generic form defaults!
  const startEditTx = (tx: LubricantTransaction) => {
    setEditingTx(tx);
    setProductId(tx.productId);
    setEntryType(tx.entryType);
    setQuantity(String(tx.quantity));
    setUnitRate(String(tx.unitRate));
    setPaymentChannel(tx.paymentChannel);
    setInvoiceRef(tx.invoiceOrReceiptRef || '');
    setRemarks(tx.remarks || '');
  };

  const handleSelectProduct = (newId: string) => {
    setProductId(newId);
    const prod = masterData.lubricantProducts.find((p) => p.id === newId);
    if (prod) {
      setUnitRate(String(prod.mrp));
    } else {
      setUnitRate('');
    }
  };

  const handleSaveTx = async (e: React.FormEvent, targetStatus: 'draft' | 'submitted' = 'submitted') => {
    e.preventDefault();
    if (!selectedProduct) {
      notify('error', 'Select an explicit lubricant SKU before saving.');
      return;
    }
    setSaving(true);
    try {
      await saveLubricantTransaction({
        existing: editingTx,
        stationId,
        businessDate,
        product: selectedProduct,
        entryType,
        quantity: Number(quantity),
        unitRate: Number(unitRate || selectedProduct.mrp),
        paymentChannel: entryType === 'sale' ? paymentChannel : 'na',
        invoiceOrReceiptRef: invoiceRef,
        targetStatus,
        remarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      resetTxForm();
      notify('success', `Lubricant ${entryType} recorded for ${selectedProduct.name}.`);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleApproveTx = async (tx: LubricantTransaction) => {
    const prod = masterData.lubricantProducts.find((p) => p.id === tx.productId);
    if (!prod) return;
    setSaving(true);
    try {
      await saveLubricantTransaction({
        existing: tx,
        stationId,
        businessDate: tx.businessDate,
        product: prod,
        entryType: tx.entryType,
        quantity: tx.quantity,
        unitRate: tx.unitRate,
        paymentChannel: tx.paymentChannel,
        invoiceOrReceiptRef: tx.invoiceOrReceiptRef,
        targetStatus: 'approved',
        remarks: tx.remarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      notify('success', `Approved and locked lubricant entry for ${tx.productName}.`);
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSave2TMeter = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await save2TMeterReading({
        existing: null,
        stationId,
        businessDate,
        machineName: '2T Machine 1',
        openingMeter: Number(m2tOpening),
        closingMeter: Number(m2tClosing),
        testingQty: Number(m2tTesting),
        ratePerLitre: Number(m2tRate),
        paymentChannel: m2tChannel,
        targetStatus: 'submitted',
        remarks: m2tRemarks,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setM2tOpening('');
      setM2tClosing('');
      setM2tRemarks('');
      notify('success', '2T Machine 1 meter entry submitted.');
    } catch (err) {
      notify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const skuStockChartData = useMemo(
    () =>
      summary.skuLedgers
        .slice(0, 8)
        .map((row) => ({
          name: row.productName.length > 14 ? `${row.productName.slice(0, 14)}…` : row.productName,
          fullName: row.productName,
          closingStock: Math.max(0, Number(row.closingStock || 0)),
          soldQty: Math.max(0, Number(row.salesQty || 0)),
        })),
    [summary.skuLedgers]
  );

  return (
    <div className="space-y-6">
      <ScreenToastBar toasts={toasts} onDismiss={dismiss} />

      {/* Lubricants Showcase Hero Banner */}
      <ScreenHeroBanner
        title={`Lubricants & 2T Oil Sales — ${formatDateDDMMYYYY(businessDate)}`}
        icon={Droplets}
        tone="cyan"
        image="lubricants"
        imageAlt="Synthetic engine oils and automotive lubricant bottles on display"
        subtitle={`${activeProducts.length} active SKU(s) · Daily Lubes Cash is strictly separated from Retail Fuel Cash custody`}
      />

      {/* 14-12-2026 & 17-12-2026 Baseline Integrity Notice */}
      <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 text-xs text-amber-950 dark:text-amber-100 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
        <div>
          <div className="font-semibold">Historical Baseline Preservation &amp; HP SKUTEX 800 ML Notice</div>
          <p className="mt-0.5 leading-relaxed">
            Closing Stock = Opening Stock + Purchases − Sales − Approved Write-offs ± Approved Adjustments. Daily Lubricants Cash is strictly separated from Retail Fuel Cash custody. Any historical 14-12-2026 / 17-12-2026 workbook variance (including HP SKUTEX 800 ML opening stock 10 vs 9 / 14.00 references) is flagged as unverified without silent alteration because the external source workbook is not attached in this session.
          </p>
        </div>
      </div>

      {/* Separated Lubes Custody KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <ColorfulStatCard
          label={`Total Lubes Sales (${formatDateDDMMYYYY(businessDate)})`}
          value={formatINR(summary.totalSalesAmount)}
          subtext="All lubricant SKUs & 2T combined"
          icon={Droplets}
          tone="cyan"
        />
        <ColorfulStatCard
          label="Lubes Cash (Separate Custody)"
          value={formatINR(summary.lubesCashAmount)}
          subtext="Not merged with Retail fuel cash"
          icon={Banknote}
          tone="sky"
        />
        <ColorfulStatCard
          label="Lubes Digital / Credit"
          value={formatINR(summary.lubesDigitalAmount + summary.lubesCreditAmount)}
          subtext="UPI, Card & credit ledger sales"
          icon={Wallet}
          tone="indigo"
        />
        <ColorfulStatCard
          label="2T Machine 1 Sales"
          value={formatINR(summary.twoTMachineSalesAmount)}
          subtext="Metered 2T dispenser output"
          icon={Gauge}
          tone="amber"
        />
      </div>

      {/* SKU Closing Stock Chart */}
      <ChartCard
        title="Lubricants Closing Stock by SKU (Units)"
        subtitle="Top catalog SKUs showing current closing balance across bottles and packs"
        icon={BarChart3}
        tone="cyan"
        heightClass="h-52"
        empty={skuStockChartData.length === 0}
        emptyMessage="Add lubricant SKUs in Super Admin → Lubricants Catalog to view live stock bars."
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={skuStockChartData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
            <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
            <Tooltip
              labelFormatter={(_, payload) => payload?.[0]?.payload?.fullName || ''}
              formatter={(val, name) => [
                `${formatIndianNumber(Number(val ?? 0), 2)} units`,
                name === 'closingStock' ? 'Closing Stock' : 'Sold Today',
              ]}
              contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px' }}
            />
            <Bar dataKey="closingStock" name="closingStock" fill="#06b6d4" radius={[5, 5, 0, 0]} maxBarSize={42} />
            <Bar dataKey="soldQty" name="soldQty" fill="#f59e0b" radius={[5, 5, 0, 0]} maxBarSize={42} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      {/* Entry Forms */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <form onSubmit={(e) => void handleSaveTx(e, 'submitted')} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <Droplets className="w-4 h-4 text-sky-600" />
              {editingTx ? `Edit Stored Entry (${editingTx.productName})` : 'Record Lubricant Sale / Purchase / Adjustment'}
            </h2>
            {editingTx && (
              <button type="button" onClick={resetTxForm} className="inline-flex items-center gap-1 text-slate-500">
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-700 mb-1">Lubricant Product (SKU) *</label>
            <select
              required
              value={productId}
              onChange={(e) => handleSelectProduct(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            >
              <option value="">— Select Lubricant SKU (No silent default) —</option>
              {activeProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.skuCode} · {p.name} ({p.packSize}) — MRP {formatINR(p.mrp)}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Entry Type *</label>
              <select
                value={entryType}
                onChange={(e) => setEntryType(e.target.value as LubricantTransaction['entryType'])}
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md"
              >
                <option value="sale">Daily Sale</option>
                <option value="purchase">Purchase</option>
                <option value="write_off">Write-Off</option>
                <option value="adjustment">Adjustment</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Quantity *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="e.g., 5"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                Unit Rate / MRP (₹) {!canEditRate && '🔒'}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                disabled={!canEditRate}
                title={canEditRate ? 'Editable by Super Admin only' : 'Auto-populated from SKU MRP (Super Admin only override)'}
                value={unitRate}
                onChange={(e) => setUnitRate(e.target.value)}
                placeholder="MRP (₹)"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num disabled:bg-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Payment Mode</label>
              <select
                value={paymentChannel}
                onChange={(e) => setPaymentChannel(e.target.value as LubricantTransaction['paymentChannel'])}
                disabled={entryType !== 'sale'}
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
              >
                <option value="cash">Lubes Cash (Separate)</option>
                <option value="upi">UPI / Digital</option>
                <option value="card_pos">Card / POS</option>
                <option value="credit">Credit</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Invoice / Receipt Ref</label>
              <input
                type="text"
                value={invoiceRef}
                onChange={(e) => setInvoiceRef(e.target.value)}
                placeholder="e.g., LUBE-INV-101"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-700 mb-1">Remarks</label>
            <input
              type="text"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Optional notes"
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </div>

          <button
            type="submit"
            disabled={saving || !selectedProduct}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {editingTx ? 'Update Entry' : 'Submit Lubricant Entry'}
          </button>
        </form>

        {/* 2T Machine 1 Meter Entry */}
        <form onSubmit={handleSave2TMeter} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
          <h2 className="font-display text-sm font-bold text-slate-900">2T Machine 1 — Meter Reading Entry</h2>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Opening Meter (L) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={m2tOpening}
                onChange={(e) => setM2tOpening(e.target.value)}
                placeholder="e.g., 100.00"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Closing Meter (L) *</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={m2tClosing}
                onChange={(e) => setM2tClosing(e.target.value)}
                placeholder="Must be ≥ Opening"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Testing (L)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={m2tTesting}
                onChange={(e) => setM2tTesting(e.target.value)}
                placeholder="0"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Rate (₹/L) *</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={m2tRate}
                onChange={(e) => setM2tRate(e.target.value)}
                placeholder="e.g., 400.00"
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md font-num"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Payment Mode</label>
              <select
                value={m2tChannel}
                onChange={(e) => setM2tChannel(e.target.value as Lubricant2TMeterReading['paymentChannel'])}
                className="w-full px-2.5 py-2 border border-slate-300 rounded-md"
              >
                <option value="cash">Lubes Cash</option>
                <option value="upi">UPI</option>
                <option value="card_pos">Card / POS</option>
                <option value="credit">Credit</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-700 mb-1">2T Machine 1 Remarks</label>
            <input
              type="text"
              value={m2tRemarks}
              onChange={(e) => setM2tRemarks(e.target.value)}
              placeholder="Optional 2T Machine 1 shift note"
              className="w-full px-3 py-2 border border-slate-300 rounded-md"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
          >
            Submit 2T Machine 1 Reading
          </button>
        </form>
      </div>

      {/* Independent Stock Ledger Table */}
      {(() => {
        const sq = skuSearch.trim().toLowerCase();
        const filteredSkus = sq
          ? summary.skuLedgers.filter(
              (r) =>
                r.productName.toLowerCase().includes(sq) ||
                r.skuCode.toLowerCase().includes(sq) ||
                (r.packSize || '').toLowerCase().includes(sq)
            )
          : summary.skuLedgers;
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Independent SKU Stock Ledger ({filteredSkus.length} / {summary.skuLedgers.length} Products)
              </h3>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={skuSearch}
                  onChange={(e) => setSkuSearch(e.target.value)}
                  placeholder="Filter SKU, product, pack..."
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-48"
                />
                {skuSearch && (
                  <button
                    type="button"
                    onClick={() => setSkuSearch('')}
                    className="px-2 py-1 text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">SKU &amp; Product</th>
                    <th className="py-2.5 px-3 text-right">MRP</th>
                    <th className="py-2.5 px-3 text-right">Opening</th>
                    <th className="py-2.5 px-3 text-right">+ Purchases</th>
                    <th className="py-2.5 px-3 text-right">− Sales</th>
                    <th className="py-2.5 px-3 text-right">Write-Off / Adj</th>
                    <th className="py-2.5 px-4 text-right">Closing Stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredSkus.map((row) => (
                    <tr key={row.productId} className="hover:bg-slate-50/70">
                      <td className="py-2 px-4">
                        <div className="font-semibold text-slate-900">{row.productName}</div>
                        <div className="text-[11px] text-slate-500 font-num">{row.skuCode} · {row.packSize}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-num">{formatINR(row.mrp)}</td>
                      <td className="py-2 px-3 text-right font-num">{formatIndianNumber(row.openingStock, 2)}</td>
                      <td className="py-2 px-3 text-right font-num text-emerald-700">{formatIndianNumber(row.purchasesQty, 2)}</td>
                      <td className="py-2 px-3 text-right font-num text-amber-700">{formatIndianNumber(row.salesQty, 2)}</td>
                      <td className="py-2 px-3 text-right font-num">
                        −{formatIndianNumber(row.approvedWriteOffsQty, 2)} / {formatIndianNumber(row.approvedAdjustmentsQty, 2)}
                      </td>
                      <td className="py-2 px-4 text-right font-num font-bold text-slate-900">{formatIndianNumber(row.closingStock, 2)}</td>
                    </tr>
                  ))}
                  {filteredSkus.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        {summary.skuLedgers.length === 0
                          ? 'Add Lubricant SKUs in Admin / Super Admin → Lubricants Catalog.'
                          : 'No SKUs match the current filter.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* Recent Lubricant Transactions */}
      {(() => {
        const tq = txSearch.trim().toLowerCase();
        const filteredTx = lubricantTransactions.filter((tx) => {
          if (txTypeFilter !== 'all' && tx.entryType !== txTypeFilter) return false;
          if (!tq) return true;
          return (
            (tx.productName || '').toLowerCase().includes(tq) ||
            (tx.businessDate || '').toLowerCase().includes(tq) ||
            (tx.invoiceOrReceiptRef || '').toLowerCase().includes(tq) ||
            (tx.status || '').toLowerCase().includes(tq)
          );
        });
        return (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Lubricant Transactions ({filteredTx.length} / {lubricantTransactions.length})
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={txSearch}
                  onChange={(e) => setTxSearch(e.target.value)}
                  placeholder="Filter product, date, invoice..."
                  className="px-2.5 py-1 text-xs border border-slate-300 rounded-md w-48"
                />
                <select
                  value={txTypeFilter}
                  onChange={(e) => setTxTypeFilter(e.target.value)}
                  className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="all">All Types</option>
                  <option value="sale">Sale</option>
                  <option value="purchase">Purchase</option>
                  <option value="write_off">Write-Off</option>
                  <option value="adjustment">Adjustment</option>
                </select>
                {(txSearch || txTypeFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setTxSearch('');
                      setTxTypeFilter('all');
                    }}
                    className="px-2 py-1 text-xs text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-3">Product</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3 text-right">Qty × Rate</th>
                    <th className="py-2.5 px-3 text-right">Amount</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredTx.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-500">
                        No lubricant transactions match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredTx.slice(0, 50).map((tx) => {
                      const locked = tx.status === 'approved' || tx.locked;
                      return (
                        <tr key={tx.id} className="hover:bg-slate-50/70">
                          <td className="py-2 px-4 font-num">{formatDateDDMMYYYY(tx.businessDate)}</td>
                          <td className="py-2 px-3 font-medium text-slate-900">{tx.productName}</td>
                          <td className="py-2 px-3">{tx.entryType.toUpperCase()}</td>
                          <td className="py-2 px-3 text-right font-num">{tx.quantity} × {formatINR(tx.unitRate)}</td>
                          <td className="py-2 px-3 text-right font-num font-semibold">{formatINR(tx.totalAmount)}</td>
                          <td className="py-2 px-3">
                            <span className="inline-flex items-center gap-1 font-semibold">
                              {locked && <Lock className="w-3 h-3 text-emerald-700" />}
                              {tx.status.toUpperCase()}
                            </span>
                          </td>
                          <td className="py-2 px-4 text-right space-x-2">
                            {!locked && (
                              <button type="button" onClick={() => startEditTx(tx)} className="text-slate-600 hover:text-slate-900">
                                <Edit2 className="w-3.5 h-3.5 inline" />
                              </button>
                            )}
                            {!locked && canApprove && (
                              <button
                                type="button"
                                onClick={() => void handleApproveTx(tx)}
                                className="inline-flex items-center gap-1 text-emerald-700 font-semibold underline"
                              >
                                <CheckCircle2 className="w-3 h-3" /> Approve
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
