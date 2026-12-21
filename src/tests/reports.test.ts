import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultReportConfigMap,
  DEFAULT_REPORT_CONFIGURATIONS,
  evaluateReportExportEligibility,
  resolveReportConfigurations,
} from '../config/reportRegistry';
import { buildCSVContent, buildExcelWorkbook, type ExportTablePayload } from '../utils/exportReports';

test('Reports: registry contains EXACTLY 16 reports with exact original names preserved', () => {
  assert.equal(DEFAULT_REPORT_CONFIGURATIONS.length, 16);
  const ids = new Set(DEFAULT_REPORT_CONFIGURATIONS.map((r) => r.reportId));
  assert.equal(ids.size, 16);

  // Verify exact 11 original report names from ReportsScreen.tsx are preserved verbatim
  const expectedOriginalNames = [
    '1. Daily Sales Report',
    '2. Monthly MS Sales Report',
    '3. Monthly HSD Sales Report',
    '4. Combined Fuel Sales Report',
    '5. Day-Wise Sales Register',
    '6. Nozzle-Wise Sales Register',
    '7. Payment-Mode Collection Report',
    '8. Cash Denomination Report',
    '9. Expense Register',
    '10. Daily Closing & Reconciliation',
    '11. Monthly Summary Report',
  ];
  const actualNames = DEFAULT_REPORT_CONFIGURATIONS.map((r) => r.reportName);
  for (const name of expectedOriginalNames) {
    assert.ok(actualNames.includes(name), `Missing exact report name: ${name}`);
  }
});

test('Reports: persisted config merges cleanly without renaming or omitting any of the 16 reports', () => {
  const defaults = buildDefaultReportConfigMap('station-main');
  const mutated = {
    ...defaults[0],
    reportName: 'TAMPERED NAME',
    enabled: false,
    configVersion: 3,
  };
  const resolved = resolveReportConfigurations([mutated], 'station-main');
  assert.equal(resolved.length, 16);
  const daily = resolved.find((r) => r.reportId === 'daily_sales')!;
  assert.equal(daily.reportName, '1. Daily Sales Report');
  assert.equal(daily.enabled, false);
  assert.equal(daily.configVersion, 3);
});

test('Reports: blocks disabled report, disabled format, unauthorized role, and unmet approval requirements', () => {
  const base = buildDefaultReportConfigMap('station-main')[0];

  // Disabled report blocked
  const disabledRes = evaluateReportExportEligibility({
    config: { ...base, enabled: false },
    userRole: 'super_admin',
    format: 'pdf',
    hasDraftRecords: false,
    hasSubmittedUnapprovedRecords: false,
    hasOpenUnclosedDays: false,
    hasUnverifiedDays: false,
    hasUnresolvedVariances: false,
  });
  assert.equal(disabledRes.allowed, false);

  // Disabled format blocked
  const formatBlocked = evaluateReportExportEligibility({
    config: { ...base, availableExportFormats: ['pdf'] },
    userRole: 'super_admin',
    format: 'excel',
    hasDraftRecords: false,
    hasSubmittedUnapprovedRecords: false,
    hasOpenUnclosedDays: false,
    hasUnverifiedDays: false,
    hasUnresolvedVariances: false,
  });
  assert.equal(formatBlocked.allowed, false);

  // Role restriction enforced
  const roleBlocked = evaluateReportExportEligibility({
    config: { ...base, allowedRoles: ['owner', 'super_admin'] },
    userRole: 'shift_operator',
    format: 'pdf',
    hasDraftRecords: false,
    hasSubmittedUnapprovedRecords: false,
    hasOpenUnclosedDays: false,
    hasUnverifiedDays: false,
    hasUnresolvedVariances: false,
  });
  assert.equal(roleBlocked.allowed, false);

  // Approved-required blocks draft/submitted data
  const approvalBlocked = evaluateReportExportEligibility({
    config: { ...base, requiredApprovalState: 'approved_required' },
    userRole: 'owner',
    format: 'pdf',
    hasDraftRecords: false,
    hasSubmittedUnapprovedRecords: true,
    hasOpenUnclosedDays: false,
    hasUnverifiedDays: false,
    hasUnresolvedVariances: false,
  });
  assert.equal(approvalBlocked.allowed, false);

  // Verified-day-required blocks unverified days
  const verifiedBlocked = evaluateReportExportEligibility({
    config: { ...base, requiredApprovalState: 'verified_day_required' },
    userRole: 'owner',
    format: 'pdf',
    hasDraftRecords: false,
    hasSubmittedUnapprovedRecords: false,
    hasOpenUnclosedDays: false,
    hasUnverifiedDays: true,
    hasUnresolvedVariances: false,
  });
  assert.equal(verifiedBlocked.allowed, false);

  // Permitted draft config triggers prominent DRAFT watermark and variance warning
  const draftAllowed = evaluateReportExportEligibility({
    config: { ...base, requiredApprovalState: 'none', watermarkEnabled: true, showVarianceWarning: true },
    userRole: 'owner',
    format: 'pdf',
    hasDraftRecords: true,
    hasSubmittedUnapprovedRecords: true,
    hasOpenUnclosedDays: true,
    hasUnverifiedDays: true,
    hasUnresolvedVariances: true,
  });
  assert.equal(draftAllowed.allowed, true);
  assert.equal(draftAllowed.showDraftWatermark, true);
  assert.equal(draftAllowed.showVarianceWarning, true);
  assert.ok(draftAllowed.watermarkText && draftAllowed.watermarkText.includes('DRAFT'));
});

test('Reports: audit metadata, watermark, and variance warnings survive CSV and Excel exports', () => {
  const payload: ExportTablePayload = {
    title: '1. Daily Sales Report',
    headerText: 'DURAI ENERGY FUELS — DAILY SALES REPORT',
    stationName: 'DURAI ENERGY FUELS',
    reportingPeriod: '17-12-2026 to 17-12-2026',
    generatedAt: '21-12-2026 09:30',
    columns: ['Business Date', 'Total Sales (₹)', 'Status'],
    rows: [['17-12-2026', '1,50,000.00', 'APPROVED [LOCKED]']],
    footerNote: 'Authoritative audit record',
    fileBaseName: 'daily_sales_17_12_2026',
    auditMeta: {
      reportId: 'daily_sales',
      configVersion: 2,
      exportedBy: 'Owner User',
      exportedByRole: 'Owner',
      approvalRequirement: 'Approved records required',
      watermarkText: 'DRAFT — UNAPPROVED DATA',
      warningMessages: ['VARIANCE WARNING: Unresolved cash difference'],
      auditReferenceId: 'aud_ref_999',
    },
  };

  const csv = buildCSVContent(payload);
  assert.ok(csv.includes('aud_ref_999'));
  assert.ok(csv.includes('DRAFT — UNAPPROVED DATA'));
  assert.ok(csv.includes('VARIANCE WARNING'));
  assert.ok(csv.includes('APPROVED [LOCKED]'));

  const wb = buildExcelWorkbook(payload);
  assert.ok(wb.SheetNames.includes('Audit Report'));
  const sheet = wb.Sheets['Audit Report'];
  const serialized = JSON.stringify(sheet);
  assert.ok(serialized.includes('aud_ref_999'));
  assert.ok(serialized.includes('DRAFT — UNAPPROVED DATA'));
});
