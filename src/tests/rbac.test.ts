import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_ROLES,
  canAccessAdminTab,
  canAccessScreen,
  canApproveSubmittedRecord,
  canAssignRole,
  canEditProtectedField,
  hasPermission,
  normalizeRole,
} from '../utils/calculations';
import { assertStaffRoleMutationAllowed, AuthorizationError } from '../utils/calculations';

test('RBAC: defines exact 5 roles and maps legacy operator safely', () => {
  assert.deepEqual(ALL_ROLES, [
    'shift_operator',
    'supervisor_manager',
    'owner',
    'admin',
    'super_admin',
  ]);
  assert.equal(normalizeRole('operator'), 'shift_operator');
  assert.equal(normalizeRole('supervisor'), 'supervisor_manager');
  assert.equal(normalizeRole('owner'), 'owner');
  assert.equal(normalizeRole('admin'), 'admin');
  assert.equal(normalizeRole('super_admin'), 'super_admin');
});

test('RBAC: Shift Operator cannot approve, unlock, or access administrative screens', () => {
  assert.equal(hasPermission('shift_operator', 'create.retailShift'), true);
  assert.equal(hasPermission('shift_operator', 'submit.retailShift'), true);
  assert.equal(hasPermission('shift_operator', 'approve.retailShift'), false);
  assert.equal(hasPermission('shift_operator', 'unlock.approvedRecord'), false);
  assert.equal(hasPermission('shift_operator', 'config.stationDetails'), false);
  assert.equal(canAccessScreen('shift_operator', 'admin'), false);
  assert.equal(canAccessScreen('shift_operator', 'superAdmin'), false);
  assert.equal(canApproveSubmittedRecord('shift_operator', 'u1', 'u2'), false);
});

test('RBAC: Supervisor/Manager can approve others but cannot self-approve or run Super Admin loaders', () => {
  assert.equal(canApproveSubmittedRecord('supervisor_manager', 'sup1', 'op1'), true);
  assert.equal(canApproveSubmittedRecord('supervisor_manager', 'sup1', 'sup1'), false);
  assert.equal(hasPermission('supervisor_manager', 'return.forCorrection'), true);
  assert.equal(hasPermission('supervisor_manager', 'referenceLoader.execute'), false);
  assert.equal(hasPermission('supervisor_manager', 'config.modules'), false);
});

test('RBAC: Owner has financial, audit, unlock, and reopen permissions without admin config/loader access', () => {
  assert.equal(hasPermission('owner', 'view.financialReports'), true);
  assert.equal(hasPermission('owner', 'audit.view'), true);
  assert.equal(hasPermission('owner', 'unlock.approvedRecord'), true);
  assert.equal(hasPermission('owner', 'reopen.closedBusinessDay'), true);
  assert.equal(hasPermission('owner', 'adjustment.financial'), true);
  assert.equal(hasPermission('owner', 'config.modules'), false);
  assert.equal(hasPermission('owner', 'referenceLoader.execute'), false);
});

test('RBAC: Admin accesses all permitted administrative categories EXCEPT H. Modules, Report Configuration, Error Log, Reference Loaders, Super Admin role, and tabs disabled by Super Admin', () => {
  assert.equal(canAccessScreen('admin', 'admin'), true);
  assert.equal(canAccessScreen('admin', 'superAdmin'), false);

  // Permitted categories by default
  const permittedTabs = [
    'station',
    'products',
    'lubricantsCatalog',
    'dispensers',
    'tanks',
    'rates',
    'shifts',
    'paymentModes',
    'expenseCategories',
    'general',
    'staffAudit',
    'rolesPermissions',
    'productGuide',
    'screenFlow',
  ] as const;
  for (const tab of permittedTabs) {
    assert.equal(canAccessAdminTab('admin', tab), true, `Admin should access ${tab}`);
  }

  // Dynamic Super Admin toggle: disabling Fuel Products & Lubricants Catalog hides them from Admin immediately
  const customVisibility = { products: false, lubricantsCatalog: false };
  assert.equal(canAccessAdminTab('admin', 'products', customVisibility), false);
  assert.equal(canAccessAdminTab('admin', 'lubricantsCatalog', customVisibility), false);
  assert.equal(canAccessAdminTab('admin', 'station', customVisibility), true);
  assert.equal(canAccessAdminTab('super_admin', 'products', customVisibility), true);
  assert.equal(canAccessAdminTab('super_admin', 'lubricantsCatalog', customVisibility), true);

  // Strict permanent exclusions for Admin
  assert.equal(canAccessAdminTab('admin', 'modules'), false);
  assert.equal(canAccessAdminTab('admin', 'reportConfig'), false);
  assert.equal(canAccessAdminTab('admin', 'errorLog'), false);
  assert.equal(canAccessAdminTab('admin', 'referenceLoader'), false);
  assert.equal(hasPermission('admin', 'config.modules'), false);
  assert.equal(hasPermission('admin', 'config.reportConfiguration'), false);
  assert.equal(hasPermission('admin', 'system.errorLog'), false);
  assert.equal(hasPermission('admin', 'referenceLoader.access'), false);
  assert.equal(hasPermission('admin', 'referenceLoader.execute'), false);
  assert.equal(hasPermission('admin', 'staff.assignSuperAdmin'), false);

  // Privilege escalation prevention
  assert.equal(canAssignRole('admin', 'shift_operator'), true);
  assert.equal(canAssignRole('admin', 'supervisor_manager'), true);
  assert.equal(canAssignRole('admin', 'owner'), true);
  assert.equal(canAssignRole('admin', 'admin'), true);
  assert.equal(canAssignRole('admin', 'super_admin'), false);
  assert.equal(canAssignRole('admin', 'admin', 'super_admin'), false);
  assert.throws(
    () => assertStaffRoleMutationAllowed('admin', 'super_admin'),
    AuthorizationError
  );
});

test('RBAC: Super Admin has full access and exclusive editability on protected fields', () => {
  assert.equal(canAccessScreen('super_admin', 'superAdmin'), true);
  assert.equal(canAccessAdminTab('super_admin', 'modules'), true);
  assert.equal(canAccessAdminTab('super_admin', 'reportConfig'), true);
  assert.equal(canAccessAdminTab('super_admin', 'errorLog'), true);
  assert.equal(canAccessAdminTab('super_admin', 'referenceLoader'), true);
  assert.equal(canAssignRole('super_admin', 'super_admin'), true);
  assert.equal(hasPermission('super_admin', 'referenceLoader.execute'), true);

  // Protected fields editable ONLY for Super Admin
  const protectedFields = [
    'retail_selling_rate',
    'lubricant_unit_rate',
    'meter_rollover_capacity',
    'locked_record_fields',
    'station_config_fields',
    'report_config_fields',
    'baseline_reference_fields',
    'module_toggles',
    'reference_loader',
  ] as const;
  for (const field of protectedFields) {
    assert.equal(canEditProtectedField('super_admin', field), true);
    assert.equal(canEditProtectedField('admin', field), false);
    assert.equal(canEditProtectedField('owner', field), false);
    assert.equal(canEditProtectedField('supervisor_manager', field), false);
    assert.equal(canEditProtectedField('shift_operator', field), false);
  }
});
