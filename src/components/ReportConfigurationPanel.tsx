import React, { useEffect, useState } from 'react';
import { FileBarChart2, Lock, Save } from 'lucide-react';
import {
  ALL_EXPORT_FORMATS,
  REPORT_APPROVAL_LABELS,
} from '../config/reportRegistry';
import { parseFriendlyError } from '../firebase';
import { ALL_ROLES, canEditProtectedField, ROLE_LABELS } from '../security/rbac';
import { saveReportConfiguration } from '../services/firestoreService';
import type {
  ReportApprovalRequirement,
  ReportBusinessDateScope,
  ReportConfiguration,
  ReportDateFilterDefault,
  ReportExportFormat,
  UserProfile,
  UserRole,
} from '../types/models';

interface ReportConfigurationPanelProps {
  configs: ReportConfiguration[];
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onNotify: (type: 'success' | 'error' | 'warning', text: string) => void;
  onDataChanged: () => Promise<void>;
}

export const ReportConfigurationPanel: React.FC<ReportConfigurationPanelProps> = ({
  configs,
  userProfile,
  effectiveRole,
  onNotify,
  onDataChanged,
}) => {
  // Respects user requirement: "Keep the fields editable for only super admin"
  const canEditFields = canEditProtectedField(effectiveRole, 'report_config_fields');

  const [selectedId, setSelectedId] = useState(configs[0]?.reportId || 'daily_sales');
  const currentSaved = configs.find((c) => c.reportId === selectedId) ?? configs[0];

  const [draft, setDraft] = useState<ReportConfiguration>(currentSaved);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (currentSaved) {
      setDraft({
        ...currentSaved,
        allowedRoles: [...currentSaved.allowedRoles],
        availableExportFormats: [...currentSaved.availableExportFormats],
      });
      setReason('');
    }
  }, [currentSaved]);

  const toggleRole = (role: UserRole) => {
    if (!canEditFields) return;
    setDraft((prev) => {
      const exists = prev.allowedRoles.includes(role);
      const next = exists
        ? prev.allowedRoles.filter((r) => r !== role)
        : [...prev.allowedRoles, role];
      return { ...prev, allowedRoles: next.length > 0 ? next : ['super_admin'] };
    });
  };

  const toggleFormat = (fmt: ReportExportFormat) => {
    if (!canEditFields) return;
    setDraft((prev) => {
      const exists = prev.availableExportFormats.includes(fmt);
      const next = exists
        ? prev.availableExportFormats.filter((f) => f !== fmt)
        : [...prev.availableExportFormats, fmt];
      return { ...prev, availableExportFormats: next };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditFields) {
      onNotify('error', 'Report configuration fields are editable by Super Admin only.');
      return;
    }
    if (reason.trim().length < 3) {
      onNotify('error', 'Enter a reason (min 3 characters) for updating this report configuration.');
      return;
    }
    setSaving(true);
    try {
      const saved = await saveReportConfiguration({
        previousConfig: currentSaved,
        nextConfig: draft,
        reason: reason.trim(),
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
      });
      await onDataChanged();
      setReason('');
      onNotify('success', `Saved "${saved.reportName}" configuration (v${saved.configVersion}) to Firestore.`);
    } catch (err) {
      onNotify('error', parseFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
            <FileBarChart2 className="w-4 h-4 text-slate-700" />
            Report Configuration (16 Reports)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Controls report visibility, role permissions, export formats (Excel/PDF/CSV/Print), approval/lock rules, DRAFT watermarks, and variance warnings across Reports &amp; Audit.
          </p>
        </div>
        {!canEditFields && (
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-50 border border-amber-200 text-amber-900 rounded-md">
            <Lock className="w-3.5 h-3.5" />
            Read-Only View — Fields Editable by Super Admin Only
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Exact 16-Report Registry List */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
            Authoritative 16-Report Inventory ({configs.length} / 16)
          </div>
          <div className="divide-y divide-slate-200 max-h-[620px] overflow-y-auto text-xs">
            {configs.map((cfg) => {
              const active = cfg.reportId === selectedId;
              return (
                <button
                  key={cfg.reportId}
                  type="button"
                  onClick={() => setSelectedId(cfg.reportId)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{cfg.reportName}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        cfg.enabled
                          ? active
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-emerald-50 text-emerald-700'
                          : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {cfg.enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className={`mt-1 text-[11px] ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                    {cfg.category} · v{cfg.configVersion} · {cfg.availableExportFormats.map((f) => f.toUpperCase()).join('/')}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Report Configuration Form */}
        {draft && (
          <form onSubmit={handleSave} className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-5 text-xs">
            <div className="border-b border-slate-200 pb-3">
              <div className="font-display text-base font-bold text-slate-900">{draft.reportName}</div>
              <div className="text-slate-500 mt-0.5">{draft.description}</div>
              <div className="mt-1 font-num text-[11px] text-slate-500">
                Report ID: {draft.reportId} · Category: {draft.category} · Config Version: v{draft.configVersion}
              </div>
            </div>

            {/* Enabled / Visible / Watermark / Variance Toggles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.enabled}
                  onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                />
                <span className="font-semibold">Enabled</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.visible}
                  onChange={(e) => setDraft({ ...draft, visible: e.target.checked })}
                />
                <span className="font-semibold">Visible</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.watermarkEnabled}
                  onChange={(e) => setDraft({ ...draft, watermarkEnabled: e.target.checked })}
                />
                <span className="font-semibold">DRAFT Watermark</span>
              </label>
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-md">
                <input
                  type="checkbox"
                  disabled={!canEditFields}
                  checked={draft.showVarianceWarning}
                  onChange={(e) => setDraft({ ...draft, showVarianceWarning: e.target.checked })}
                />
                <span className="font-semibold">Variance Warning</span>
              </label>
            </div>

            {/* Allowed Roles */}
            <div>
              <div className="font-semibold text-slate-700 mb-2">Allowed Roles</div>
              <div className="flex flex-wrap gap-2">
                {ALL_ROLES.map((r) => (
                  <label
                    key={r}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-slate-200 rounded-md bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      disabled={!canEditFields}
                      checked={draft.allowedRoles.includes(r)}
                      onChange={() => toggleRole(r)}
                    />
                    <span>{ROLE_LABELS[r]}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Export Formats */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="font-semibold text-slate-700 mb-2">Available Export Formats</div>
                <div className="flex flex-wrap gap-2">
                  {ALL_EXPORT_FORMATS.map((fmt) => (
                    <label
                      key={fmt}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border border-slate-200 rounded-md bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        disabled={!canEditFields}
                        checked={draft.availableExportFormats.includes(fmt)}
                        onChange={() => toggleFormat(fmt)}
                      />
                      <span className="uppercase font-semibold">{fmt}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Export Format</label>
                <select
                  disabled={!canEditFields}
                  value={draft.defaultExportFormat}
                  onChange={(e) => setDraft({ ...draft, defaultExportFormat: e.target.value as ReportExportFormat })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  {ALL_EXPORT_FORMATS.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Approval / Lock & Completeness Requirements */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Required Approval / Lock State</label>
                <select
                  disabled={!canEditFields}
                  value={draft.requiredApprovalState}
                  onChange={(e) =>
                    setDraft({ ...draft, requiredApprovalState: e.target.value as ReportApprovalRequirement })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  {(Object.keys(REPORT_APPROVAL_LABELS) as ReportApprovalRequirement[]).map((k) => (
                    <option key={k} value={k}>
                      {REPORT_APPROVAL_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Required Data Completeness</label>
                <select
                  disabled={!canEditFields}
                  value={draft.requiredDataCompleteness}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      requiredDataCompleteness: e.target.value as ReportConfiguration['requiredDataCompleteness'],
                    })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  <option value="any">Any Calendar Days</option>
                  <option value="operating_days_only">Operating Days Only</option>
                  <option value="complete_days_only">Complete Operating Days Only</option>
                </select>
              </div>
            </div>

            {/* Date Filters & Business-Date Scope */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Date Filter</label>
                <select
                  disabled={!canEditFields}
                  value={draft.defaultDateFilter}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultDateFilter: e.target.value as ReportDateFilterDefault })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  <option value="date">Single Business Date</option>
                  <option value="month">Month &amp; Year</option>
                  <option value="year">Full Calendar Year</option>
                  <option value="custom">Custom Range</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Business-Date Scope</label>
                <select
                  disabled={!canEditFields}
                  value={draft.businessDateScope}
                  onChange={(e) =>
                    setDraft({ ...draft, businessDateScope: e.target.value as ReportBusinessDateScope })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                >
                  <option value="single_day">Single Day</option>
                  <option value="period_range">Selected Period Range</option>
                  <option value="month_to_date">Month To Date</option>
                  <option value="all_operating_days">All Operating Days</option>
                </select>
              </div>
            </div>

            {/* Header, Footer & Watermark Text */}
            <div className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Report Header Text</label>
                <input
                  type="text"
                  disabled={!canEditFields}
                  value={draft.headerText}
                  onChange={(e) => setDraft({ ...draft, headerText: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Report Footer Text</label>
                <input
                  type="text"
                  disabled={!canEditFields}
                  value={draft.footerText}
                  onChange={(e) => setDraft({ ...draft, footerText: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">DRAFT Watermark Banner Text</label>
                <input
                  type="text"
                  disabled={!canEditFields}
                  value={draft.draftWatermarkText}
                  onChange={(e) => setDraft({ ...draft, draftWatermarkText: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
            </div>

            {canEditFields && (
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Mandatory Audit Reason for Configuration Update *
                  </label>
                  <input
                    type="text"
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g., Require approved shifts before exporting monthly MS report"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving ? 'Saving...' : `Save Configuration (v${draft.configVersion + 1})`}
                  </button>
                </div>
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
};
