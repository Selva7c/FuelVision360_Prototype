import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_ROLES,
  canAccessAdminTab,
  canAccessScreen,
  canActorEditModuleForRole,
  canApproveSubmittedRecord,
  canAssignRole,
  canEditProtectedField,
  hasPermission,
  isModuleEnabledForRole,
  normalizeRole,
  resolveEffectiveRole,
} from '../utils/calculations';
import { assertStaffRoleMutationAllowed, AuthorizationError } from '../utils/calculations';
import type { User } from 'firebase/auth';
import type { UserProfile } from '../types/models';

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

test('RBAC: Admin has full functional parity with Super Admin EXCEPT H. Modules and separate Super Admin identity safeguard', () => {
  assert.equal(canAccessScreen('admin', 'admin'), true);
  assert.equal(canAccessScreen('admin', 'superAdmin'), false);

  // Permitted categories by default (ALL categories except H. Modules!)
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
    'reportConfig',
    'errorLog',
    'productGuide',
    'screenFlow',
    'referenceLoader',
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

  // ONLY functional exclusion for Admin is H. Modules (`config.modules`) + separate Super Admin identity safeguard
  assert.equal(canAccessAdminTab('admin', 'modules'), false);
  assert.equal(hasPermission('admin', 'config.modules'), false);
  assert.equal(hasPermission('admin', 'staff.assignSuperAdmin'), false);

  // Admin HAS reportConfig, errorLog, and referenceLoader functional capabilities
  assert.equal(hasPermission('admin', 'config.reportConfiguration'), true);
  assert.equal(hasPermission('admin', 'system.errorLog'), true);
  assert.equal(hasPermission('admin', 'referenceLoader.access'), true);
  assert.equal(hasPermission('admin', 'referenceLoader.execute'), true);

  // Separate privilege escalation safeguard: Admin cannot grant/modify/revoke super_admin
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

test('RBAC: Super Admin & Admin field editability (Admin equals Super Admin except module_toggles) + consistent separation of duties', () => {
  assert.equal(canAccessScreen('super_admin', 'superAdmin'), true);
  assert.equal(canAccessAdminTab('super_admin', 'modules'), true);
  assert.equal(canAccessAdminTab('super_admin', 'reportConfig'), true);
  assert.equal(canAccessAdminTab('super_admin', 'errorLog'), true);
  assert.equal(canAccessAdminTab('super_admin', 'referenceLoader'), true);
  assert.equal(canAssignRole('super_admin', 'super_admin'), true);
  assert.equal(hasPermission('super_admin', 'referenceLoader.execute'), true);

  // Protected fields editable by Super Admin AND Admin, EXCEPT module_toggles (Super Admin ONLY)
  const adminAndSuperAdminFields = [
    'retail_selling_rate',
    'lubricant_unit_rate',
    'meter_rollover_capacity',
    'locked_record_fields',
    'station_config_fields',
    'report_config_fields',
    'baseline_reference_fields',
    'reference_loader',
  ] as const;
  for (const field of adminAndSuperAdminFields) {
    assert.equal(canEditProtectedField('super_admin', field), true);
    assert.equal(canEditProtectedField('admin', field), true);
    assert.equal(canEditProtectedField('owner', field), false);
    assert.equal(canEditProtectedField('supervisor_manager', field), false);
    assert.equal(canEditProtectedField('shift_operator', field), false);
  }
  assert.equal(canEditProtectedField('super_admin', 'module_toggles'), true);
  assert.equal(canEditProtectedField('admin', 'module_toggles'), false);

  // Consistent separation of duties: Supervisor, Owner, and Admin cannot self-approve their own submission
  assert.equal(canApproveSubmittedRecord('supervisor_manager', 'u1', 'u1', 'approve.retailShift'), false);
  assert.equal(canApproveSubmittedRecord('owner', 'u1', 'u1', 'approve.retailShift'), false);
  assert.equal(canApproveSubmittedRecord('admin', 'u1', 'u1', 'approve.retailShift'), false);
  assert.equal(canApproveSubmittedRecord('owner', 'u2', 'u1', 'approve.retailShift'), true);
  assert.equal(canApproveSubmittedRecord('admin', 'u2', 'u1', 'approve.retailShift'), true);
  // Even Super Admin cannot silently self-approve without explicit emergency override flag & valid reason
  assert.equal(canApproveSubmittedRecord('super_admin', 'u1', 'u1', 'approve.retailShift'), false);
  assert.equal(canApproveSubmittedRecord('super_admin', 'u1', 'u1', 'approve.retailShift', true, 'short'), false);
  assert.equal(
    canApproveSubmittedRecord('super_admin', 'u1', 'u1', 'approve.retailShift', true, 'Emergency night audit sign-off'),
    true
  );
});

test('RBAC: Modules x Roles Matrix controls all roles and enforces Super Admin vs Admin edit boundaries', () => {
  const customMatrix = {
    shift_operator: {
      'screen:reports': false,
      'screen:expenses': false,
      'adminTab:productGuide': true,
    },
    supervisor_manager: {
      'screen:lubricants': false,
    },
    owner: {
      'adminTab:screenFlow': true,
    },
    admin: {
      'adminTab:products': false,
      'adminTab:lubricantsCatalog': false,
    },
  } as const;

  // Live screen enforcement for Shift Operator & Supervisor
  assert.equal(canAccessScreen('shift_operator', 'reports', customMatrix), false);
  assert.equal(canAccessScreen('shift_operator', 'expenses', customMatrix), false);
  assert.equal(canAccessScreen('shift_operator', 'retail', customMatrix), true);
  assert.equal(canAccessScreen('supervisor_manager', 'lubricants', customMatrix), false);
  // Operator granted Product Guide tab -> can open Admin Panel ONLY to Product Guide
  assert.equal(canAccessScreen('shift_operator', 'admin', customMatrix), true);
  assert.equal(canAccessAdminTab('shift_operator', 'productGuide', undefined, customMatrix), true);
  assert.equal(canAccessAdminTab('shift_operator', 'station', undefined, customMatrix), false);
  // Admin respects roleMatrix disables
  assert.equal(canAccessAdminTab('admin', 'products', undefined, customMatrix), false);
  assert.equal(canAccessAdminTab('admin', 'lubricantsCatalog', undefined, customMatrix), false);
  assert.equal(canAccessAdminTab('admin', 'station', undefined, customMatrix), true);

  // Super Admin can edit Shift Operator, Supervisor, Owner, and Admin on non-exclusive modules (including reportConfig, errorLog, referenceLoader)
  assert.equal(canActorEditModuleForRole('super_admin', 'shift_operator', 'screen:reports', customMatrix), true);
  assert.equal(canActorEditModuleForRole('super_admin', 'admin', 'adminTab:products', customMatrix), true);
  assert.equal(canActorEditModuleForRole('super_admin', 'admin', 'adminTab:reportConfig', customMatrix), true);
  assert.equal(canActorEditModuleForRole('super_admin', 'admin', 'adminTab:errorLog', customMatrix), true);
  assert.equal(canActorEditModuleForRole('super_admin', 'admin', 'adminTab:referenceLoader', customMatrix), true);
  // Nobody can toggle Super Admin or H. Modules for non-Super-Admin
  assert.equal(canActorEditModuleForRole('super_admin', 'super_admin', 'screen:dashboard', customMatrix), false);
  assert.equal(canActorEditModuleForRole('super_admin', 'admin', 'adminTab:modules', customMatrix), false);

  // Defect 16: Admin has full parity with Super Admin across all non-Super-Admin roles EXCEPT H. Modules (adminTab:modules)
  assert.equal(canActorEditModuleForRole('admin', 'shift_operator', 'screen:reports', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'supervisor_manager', 'screen:lubricants', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'owner', 'adminTab:station', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'admin', 'adminTab:station', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'admin', 'adminTab:reportConfig', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'admin', 'adminTab:errorLog', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'admin', 'adminTab:referenceLoader', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'owner', 'adminTab:products', customMatrix), true);
  assert.equal(canActorEditModuleForRole('admin', 'super_admin', 'screen:dashboard', customMatrix), false);
  assert.equal(canActorEditModuleForRole('admin', 'owner', 'adminTab:modules', customMatrix), false);
  assert.equal(canActorEditModuleForRole('admin', 'admin', 'adminTab:modules', customMatrix), false);
  assert.equal(isModuleEnabledForRole('super_admin', 'adminTab:modules', customMatrix), true);
  assert.equal(isModuleEnabledForRole('admin', 'adminTab:modules', customMatrix), false);
});

test('RBAC: resolveEffectiveRole recognizes bootstrap Super Admin consistently without bypassing deactivation or email verification', () => {
  const makeUser = (email: string, emailVerified: boolean) =>
    ({ uid: 'u_boot', email, emailVerified } as unknown as User);
  const makeProfile = (role: UserProfile['role'], active: boolean): UserProfile => ({
    uid: 'u_boot',
    stationId: 'station-main',
    displayName: 'Selva Kumar',
    email: 'kumar.selva.c@gmail.com',
    role,
    active,
  });

  // Verified bootstrap email before /users/{uid} exists -> super_admin
  assert.equal(resolveEffectiveRole(makeUser('kumar.selva.c@gmail.com', true), null), 'super_admin');
  // Case-insensitive + trimmed email match -> super_admin
  assert.equal(resolveEffectiveRole(makeUser(' Kumar.Selva.C@Gmail.com ', true), makeProfile('super_admin', true)), 'super_admin');
  // Active bootstrap user whose stored role drifted -> super_admin
  assert.equal(resolveEffectiveRole(makeUser('kumar.selva.c@gmail.com', true), makeProfile('shift_operator', true)), 'super_admin');
  // Deactivated bootstrap user (active: false) MUST NOT bypass deactivation!
  assert.equal(resolveEffectiveRole(makeUser('kumar.selva.c@gmail.com', true), makeProfile('super_admin', false)), 'shift_operator');
  // Unverified bootstrap email MUST NOT receive super_admin!
  assert.equal(resolveEffectiveRole(makeUser('kumar.selva.c@gmail.com', false), makeProfile('super_admin', true)), 'shift_operator');
  // Standard active roles resolve from authoritative profile; inactive/missing profile falls back to least-privilege
  assert.equal(resolveEffectiveRole(makeUser('admin@durai.in', true), makeProfile('admin', true)), 'admin');
  assert.equal(resolveEffectiveRole(makeUser('admin@durai.in', true), makeProfile('admin', false)), 'shift_operator');
  assert.equal(resolveEffectiveRole(makeUser('stranger@durai.in', true), null), 'shift_operator');
});

