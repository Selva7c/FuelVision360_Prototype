import type { User } from 'firebase/auth';
import { BOOTSTRAPPED_SUPER_ADMIN_EMAIL } from '../firebase';
import type { AdminTabId, AppScreenId, UserProfile, UserRole } from '../types/models';

export const ALL_ROLES: readonly UserRole[] = [
  'shift_operator',
  'supervisor_manager',
  'owner',
  'admin',
  'super_admin',
] as const;

export const ROLE_LABELS: Record<UserRole, string> = {
  shift_operator: 'Shift Operator',
  supervisor_manager: 'Supervisor / Manager',
  owner: 'Owner',
  admin: 'Admin',
  super_admin: 'Super Admin',
};

export const ROLE_RANK: Record<UserRole, number> = {
  shift_operator: 1,
  supervisor_manager: 2,
  owner: 3,
  admin: 4,
  super_admin: 5,
};

export type PermissionKey =
  // Screen access
  | 'screen.dashboard'
  | 'screen.retail'
  | 'screen.tankStock'
  | 'screen.collections'
  | 'screen.creditLedger'
  | 'screen.cashDenominations'
  | 'screen.expenses'
  | 'screen.dailySummary'
  | 'screen.lubricants'
  | 'screen.reports'
  | 'screen.admin'
  | 'screen.superAdmin'
  // View access
  | 'view.operationalHistory'
  | 'view.financialReports'
  | 'view.auditLogs'
  | 'view.baselineReference'
  // Create operations
  | 'create.retailShift'
  | 'create.tankDip'
  | 'create.tankerReceipt'
  | 'create.collection'
  | 'create.creditEntry'
  | 'create.cashDenomination'
  | 'create.expense'
  | 'create.lubricantEntry'
  // Edit operations
  | 'edit.draftRecords'
  | 'edit.sellingRateOverride' // SUPER ADMIN ONLY
  | 'edit.protectedMasterFields' // SUPER ADMIN ONLY
  | 'edit.lockedRecordOverride' // SUPER ADMIN ONLY
  | 'edit.approvedExpenses'
  // Delete / Cancel operations
  | 'delete.draftRecords'
  | 'delete.approvedRecords' // Never casual delete; strictly super_admin recovery only
  // Submit operations
  | 'submit.retailShift'
  | 'submit.tankDip'
  | 'submit.collection'
  | 'submit.cashDenomination'
  | 'submit.expense'
  | 'submit.lubricantEntry'
  | 'submit.dailyClosing'
  // Approve / Return operations
  | 'approve.retailShift'
  | 'approve.tankDip'
  | 'approve.tankerReceipt'
  | 'approve.stockAdjustment'
  | 'approve.settlement'
  | 'approve.cashDenomination'
  | 'approve.expense'
  | 'approve.lubricantEntry'
  | 'approve.dailyClose'
  | 'approve.dailyVerify'
  | 'return.forCorrection'
  // Lock / Unlock / Reopen operations
  | 'lock.records'
  | 'unlock.approvedRecord'
  | 'reopen.closedBusinessDay'
  // Financial adjustments & reversals
  | 'adjustment.financial'
  | 'adjustment.stock'
  | 'reversal.payment'
  | 'reversal.credit'
  | 'reversal.expense'
  // Export permissions
  | 'export.excel'
  | 'export.pdf'
  | 'export.csv'
  | 'export.print'
  // Configuration access
  | 'config.stationDetails'
  | 'config.fuelProducts'
  | 'config.lubricantsCatalog'
  | 'config.dispensersNozzles'
  | 'config.fuelTanks'
  | 'config.fuelRates'
  | 'config.shifts'
  | 'config.paymentModes'
  | 'config.expenseCategories'
  | 'config.generalSettings'
  | 'config.reportConfiguration'
  | 'config.guides'
  | 'config.modules' // SUPER ADMIN ONLY — Admin strictly excluded
  // Staff management
  | 'staff.view'
  | 'staff.manage'
  | 'staff.assignSuperAdmin' // SUPER ADMIN ONLY — prevents privilege escalation
  // Audit & Reference data loader
  | 'audit.view'
  | 'referenceLoader.access' // SUPER ADMIN ONLY — Admin strictly excluded
  | 'referenceLoader.execute'; // SUPER ADMIN ONLY — Admin strictly excluded

const SHIFT_OPERATOR_PERMISSIONS: PermissionKey[] = [
  'screen.dashboard',
  'screen.retail',
  'screen.tankStock',
  'screen.collections',
  'screen.creditLedger',
  'screen.cashDenominations',
  'screen.expenses',
  'screen.dailySummary',
  'screen.lubricants',
  'screen.reports',
  'view.operationalHistory',
  'create.retailShift',
  'create.tankDip',
  'create.tankerReceipt',
  'create.collection',
  'create.creditEntry',
  'create.cashDenomination',
  'create.expense',
  'create.lubricantEntry',
  'edit.draftRecords',
  'delete.draftRecords',
  'submit.retailShift',
  'submit.tankDip',
  'submit.collection',
  'submit.cashDenomination',
  'submit.expense',
  'submit.lubricantEntry',
  'export.print',
  'export.pdf',
];

const SUPERVISOR_MANAGER_PERMISSIONS: PermissionKey[] = [
  ...SHIFT_OPERATOR_PERMISSIONS,
  'view.financialReports',
  'submit.dailyClosing',
  'approve.retailShift',
  'approve.tankDip',
  'approve.tankerReceipt',
  'approve.settlement',
  'approve.cashDenomination',
  'approve.expense',
  'approve.lubricantEntry',
  'approve.dailyClose',
  'return.forCorrection',
  'lock.records',
  'export.excel',
  'export.csv',
  'staff.view',
];

const OWNER_PERMISSIONS: PermissionKey[] = [
  ...SUPERVISOR_MANAGER_PERMISSIONS,
  'view.auditLogs',
  'view.baselineReference',
  'audit.view',
  'approve.stockAdjustment',
  'approve.dailyVerify',
  'unlock.approvedRecord',
  'reopen.closedBusinessDay',
  'adjustment.financial',
  'adjustment.stock',
  'reversal.payment',
  'reversal.credit',
  'reversal.expense',
];

const ADMIN_PERMISSIONS: PermissionKey[] = [
  ...OWNER_PERMISSIONS,
  'screen.admin',
  'config.stationDetails',
  'config.fuelProducts',
  'config.lubricantsCatalog',
  'config.dispensersNozzles',
  'config.fuelTanks',
  'config.fuelRates',
  'config.shifts',
  'config.paymentModes',
  'config.expenseCategories',
  'config.generalSettings',
  'config.reportConfiguration',
  'config.guides',
  'staff.manage',
  // STRICT EXCLUSIONS for Admin:
  // - NO screen.superAdmin
  // - NO config.modules (H. Modules)
  // - NO referenceLoader.access / referenceLoader.execute
  // - NO staff.assignSuperAdmin
  // - NO edit.sellingRateOverride / edit.protectedMasterFields / edit.lockedRecordOverride
];

const SUPER_ADMIN_PERMISSIONS: PermissionKey[] = [
  ...ADMIN_PERMISSIONS,
  'screen.superAdmin',
  'config.modules',
  'staff.assignSuperAdmin',
  'referenceLoader.access',
  'referenceLoader.execute',
  'edit.sellingRateOverride',
  'edit.protectedMasterFields',
  'edit.lockedRecordOverride',
  'edit.approvedExpenses',
  'delete.approvedRecords',
];

export const ROLE_PERMISSION_MATRIX: Record<UserRole, ReadonlySet<PermissionKey>> = {
  shift_operator: new Set(SHIFT_OPERATOR_PERMISSIONS),
  supervisor_manager: new Set(SUPERVISOR_MANAGER_PERMISSIONS),
  owner: new Set(OWNER_PERMISSIONS),
  admin: new Set(ADMIN_PERMISSIONS),
  super_admin: new Set(SUPER_ADMIN_PERMISSIONS),
};

/**
 * Safely normalizes legacy or persisted role names into one of the 5 authoritative roles.
 * Legacy 'operator' maps to 'shift_operator' without mutating historical records.
 */
export function normalizeRole(rawRole?: string | null): UserRole {
  if (!rawRole) return 'shift_operator';
  const cleaned = rawRole.trim().toLowerCase();
  if (cleaned === 'super_admin' || cleaned === 'superadmin') return 'super_admin';
  if (cleaned === 'admin') return 'admin';
  if (cleaned === 'owner') return 'owner';
  if (cleaned === 'supervisor_manager' || cleaned === 'supervisor' || cleaned === 'manager') {
    return 'supervisor_manager';
  }
  return 'shift_operator';
}

export function resolveEffectiveRole(
  fbUser: User | null,
  profile: UserProfile | null
): UserRole {
  if (!fbUser || !fbUser.emailVerified) return 'shift_operator';
  if (fbUser.email?.toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase()) {
    return 'super_admin';
  }
  if (!profile || !profile.active) return 'shift_operator';
  return normalizeRole(profile.role);
}

export function hasPermission(role: UserRole, permission: PermissionKey): boolean {
  return ROLE_PERMISSION_MATRIX[role]?.has(permission) ?? false;
}

export function canAccessScreen(role: UserRole, screenId: AppScreenId): boolean {
  const screenPermMap: Record<AppScreenId, PermissionKey> = {
    dashboard: 'screen.dashboard',
    retail: 'screen.retail',
    tankStock: 'screen.tankStock',
    collections: 'screen.collections',
    creditLedger: 'screen.creditLedger',
    cashDenominations: 'screen.cashDenominations',
    expenses: 'screen.expenses',
    dailySummary: 'screen.dailySummary',
    lubricants: 'screen.lubricants',
    reports: 'screen.reports',
    admin: 'screen.admin',
    superAdmin: 'screen.superAdmin',
  };
  return hasPermission(role, screenPermMap[screenId]);
}

export const SUPER_ADMIN_ONLY_TABS: readonly AdminTabId[] = ['modules', 'referenceLoader'] as const;

export function canAccessAdminTab(role: UserRole, tabId: AdminTabId): boolean {
  if (tabId === 'modules') return hasPermission(role, 'config.modules');
  if (tabId === 'referenceLoader') return hasPermission(role, 'referenceLoader.access');
  if (tabId === 'staffAudit') return hasPermission(role, 'staff.manage') || hasPermission(role, 'audit.view');
  if (tabId === 'reportConfig') return hasPermission(role, 'config.reportConfiguration');
  if (tabId === 'productGuide' || tabId === 'screenFlow') return hasPermission(role, 'config.guides');
  return hasPermission(role, 'screen.admin') || hasPermission(role, 'screen.superAdmin');
}

/**
 * Prevents privilege escalation:
 * - Only Super Admin can assign, modify, or revoke the 'super_admin' role.
 * - Admin can assign/manage shift_operator, supervisor_manager, owner, and admin (never super_admin).
 */
export function canAssignRole(actorRole: UserRole, targetRole: UserRole, existingTargetRole?: UserRole): boolean {
  if (!hasPermission(actorRole, 'staff.manage')) return false;
  if (targetRole === 'super_admin' || existingTargetRole === 'super_admin') {
    return hasPermission(actorRole, 'staff.assignSuperAdmin');
  }
  return actorRole === 'super_admin' || actorRole === 'admin';
}

/**
 * Separation of duties:
 * - Shift Operator can NEVER approve records (including their own).
 * - Supervisor/Manager cannot approve their own submitted operational record unless elevated (Owner/Admin/Super Admin).
 */
export function canApproveSubmittedRecord(
  actorRole: UserRole,
  actorUid: string,
  submittedByUid?: string,
  permission: PermissionKey = 'approve.retailShift'
): boolean {
  if (!hasPermission(actorRole, permission)) return false;
  if (actorRole === 'shift_operator') return false;
  if (actorRole === 'supervisor_manager' && submittedByUid && submittedByUid === actorUid) {
    return false;
  }
  return true;
}

/**
 * Enforces "Keep the fields editable for only super admin" consistently across
 * operational rate overrides, protected master/config fields, locked records, and system settings.
 */
export type SuperAdminProtectedField =
  | 'retail_selling_rate'
  | 'lubricant_unit_rate'
  | 'meter_rollover_capacity'
  | 'locked_record_fields'
  | 'station_config_fields'
  | 'report_config_fields'
  | 'baseline_reference_fields'
  | 'module_toggles'
  | 'reference_loader';

export function isSuperAdminEditableOnly(role: UserRole): boolean {
  return role === 'super_admin';
}

export function canEditProtectedField(role: UserRole, _field: SuperAdminProtectedField): boolean {
  return role === 'super_admin';
}

export function getPermissionMatrixRows(): Array<{
  permission: PermissionKey;
  shift_operator: boolean;
  supervisor_manager: boolean;
  owner: boolean;
  admin: boolean;
  super_admin: boolean;
}> {
  const allPerms = Array.from(ROLE_PERMISSION_MATRIX.super_admin);
  return allPerms.map((permission) => ({
    permission,
    shift_operator: ROLE_PERMISSION_MATRIX.shift_operator.has(permission),
    supervisor_manager: ROLE_PERMISSION_MATRIX.supervisor_manager.has(permission),
    owner: ROLE_PERMISSION_MATRIX.owner.has(permission),
    admin: ROLE_PERMISSION_MATRIX.admin.has(permission),
    super_admin: ROLE_PERMISSION_MATRIX.super_admin.has(permission),
  }));
}
