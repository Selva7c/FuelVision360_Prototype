import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERROR_CATALOG,
  resolveGuidedError,
  sanitizeDiagnosticText,
  type GuidedErrorCode,
} from '../utils/errorCatalog';
import {
  AuthenticationRequiredError,
  AuthorizationError,
  BackendFunctionError,
  DuplicateIdempotencyError,
  InvalidConfigurationError,
  StateTransitionError,
} from '../utils/calculations';
import { buildSafeModules, DEFAULT_MODULE_CONFIG } from '../services/firestoreService';
import type { ModuleConfig } from '../types/models';

const FULL_MODULES: ModuleConfig = {
  dashboard: true,
  retail: true,
  tankStock: true,
  collections: true,
  creditLedger: true,
  cashDenominations: true,
  expenses: true,
  dailySummary: true,
  reports: true,
  lubricants: true,
};

test('Module Defaults & Migration Safety: Lubricants and Credit Ledger are disabled by default and existing customer settings are preserved', () => {
  assert.equal(DEFAULT_MODULE_CONFIG.lubricants, false, 'Lubricants MUST be disabled by default');
  assert.equal(DEFAULT_MODULE_CONFIG.creditLedger, false, 'Credit Ledger MUST be disabled by default');
  assert.equal(DEFAULT_MODULE_CONFIG.dashboard, true);
  assert.equal(DEFAULT_MODULE_CONFIG.retail, true);
  assert.equal(DEFAULT_MODULE_CONFIG.tankStock, true);
  assert.equal(DEFAULT_MODULE_CONFIG.collections, true);
  assert.equal(DEFAULT_MODULE_CONFIG.cashDenominations, true);
  assert.equal(DEFAULT_MODULE_CONFIG.expenses, true);
  assert.equal(DEFAULT_MODULE_CONFIG.dailySummary, true);
  assert.equal(DEFAULT_MODULE_CONFIG.reports, true);

  // Brand-new station (no existing config) -> lubricants & creditLedger default to false
  const brandNew = buildSafeModules(undefined, undefined, 'super_admin');
  assert.equal(brandNew.lubricants, false);
  assert.equal(brandNew.creditLedger, false);
  assert.equal(brandNew.dashboard, true);

  // Migration / partial update on existing customer station where lubricants & creditLedger were ALREADY enabled:
  // MUST NOT unexpectedly overwrite existing customer settings!
  const existingCustomer: Partial<ModuleConfig> = {
    dashboard: true,
    retail: true,
    tankStock: true,
    collections: true,
    creditLedger: true,
    cashDenominations: true,
    expenses: false,
    dailySummary: true,
    reports: true,
    lubricants: true,
  };
  const preservedAfterPartialUpdate = buildSafeModules({ retail: true }, existingCustomer, 'super_admin');
  assert.equal(preservedAfterPartialUpdate.lubricants, true, 'Existing customer lubricants=true must be preserved');
  assert.equal(preservedAfterPartialUpdate.creditLedger, true, 'Existing customer creditLedger=true must be preserved');
  assert.equal(preservedAfterPartialUpdate.expenses, false, 'Existing customer expenses=false must be preserved');

  // Non-Super Admin attempting to mutate modules -> strictly preserves existing settings (never applies incoming changes)
  const adminAttempt = buildSafeModules(
    { lubricants: false, creditLedger: false, expenses: true },
    existingCustomer,
    'admin'
  );
  assert.equal(adminAttempt.lubricants, true);
  assert.equal(adminAttempt.creditLedger, true);
  assert.equal(adminAttempt.expenses, false);
});

test('Guided Error Resolution: covers all 20 operational, configuration, RBAC, Auth, Firestore, Cloud Function, network, report, and runtime error scenarios', () => {
  const scenarios: Array<{
    name: string;
    error: unknown;
    ctx?: Parameters<typeof resolveGuidedError>[1];
    expectedCode: GuidedErrorCode;
  }> = [
    {
      name: '1. Missing required field',
      error: new Error('Customer name is required before saving.'),
      ctx: { role: 'shift_operator', screen: 'creditLedger', missingFields: ['Customer Name'] },
      expectedCode: 'FV_VAL_REQUIRED_FIELD',
    },
    {
      name: '2. Invalid input format / negative number',
      error: new Error('Amount must be a positive number greater than 0.'),
      ctx: { role: 'shift_operator', screen: 'expenses' },
      expectedCode: 'FV_VAL_INVALID_FORMAT',
    },
    {
      name: '3. Invalid nozzle meter reading (closing < opening)',
      error: new Error('Closing reading cannot be lower than opening reading without meter rollover.'),
      ctx: { role: 'shift_operator', screen: 'retail' },
      expectedCode: 'FV_VAL_METER_READING_INVALID',
    },
    {
      name: '4. Unmapped nozzle to fuel tank',
      error: new Error('Nozzle P1 is not linked to an active fuel tank.'),
      ctx: { role: 'admin', screen: 'retail', nozzleLabel: 'P1 (MS)', modules: FULL_MODULES },
      expectedCode: 'FV_CFG_NOZZLE_UNMAPPED',
    },
    {
      name: '5. Missing station master config',
      error: new Error('Please configure active expense categories first.'),
      ctx: { role: 'admin', screen: 'expenses', modules: FULL_MODULES },
      expectedCode: 'FV_CFG_MISSING_MASTER',
    },
    {
      name: '6. Incomplete shift / daily closing (missing cash denomination)',
      error: new Error('Cash denomination count is required before closing the business day.'),
      ctx: { role: 'supervisor_manager', screen: 'dailySummary', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_SHIFT_CLOSING_INCOMPLETE',
    },
    {
      name: '7. Tank dip variance / capacity exceeded',
      error: new Error('Tanker receipt exceeds tank capacity limit.'),
      ctx: {
        role: 'supervisor_manager',
        screen: 'tankStock',
        varianceLitres: 185.5,
        maxVarianceLitres: 50,
        modules: FULL_MODULES,
      },
      expectedCode: 'FV_OPS_TANK_DIP_VARIANCE',
    },
    {
      name: '8. Duplicate Bank UTR reference',
      error: Object.assign(new Error('Duplicate UTR reference UTR99887766 already used.'), {
        code: 'functions/already-exists',
      }),
      ctx: { role: 'supervisor_manager', screen: 'collections', utrValue: 'UTR99887766', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_DUPLICATE_UTR',
    },
    {
      name: '9. Duplicate voucher / idempotency collision',
      error: new DuplicateIdempotencyError('Duplicate voucher detected'),
      ctx: { role: 'shift_operator', screen: 'expenses', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_DUPLICATE_VOUCHER',
    },
    {
      name: '10. Credit settlement over-collection',
      error: new Error('Settlement amount exceeds outstanding balance for customer.'),
      ctx: { role: 'supervisor_manager', screen: 'creditLedger', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_OVER_COLLECTION',
    },
    {
      name: '11. Locked / approved record edit blocked',
      error: new Error('Record is hard-locked after approval and cannot edit approved figures.'),
      ctx: { role: 'shift_operator', screen: 'retail', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_LOCKED_RECORD',
    },
    {
      name: '12. Historical / future business date read-only',
      error: new Error('Writes to a previous business date require an audited historical reopen.'),
      ctx: { role: 'shift_operator', screen: 'collections', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_HISTORICAL_DATE_READONLY',
    },
    {
      name: '13. Invalid state transition / SoD violation',
      error: new StateTransitionError('Self-approval is blocked by separation of duties.'),
      ctx: { role: 'supervisor_manager', screen: 'retail', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_INVALID_TRANSITION',
    },
    {
      name: '14. Optimistic concurrency conflict',
      error: Object.assign(new Error('Concurrency conflict: expected version 2.'), { code: 'functions/aborted' }),
      ctx: { role: 'owner', screen: 'dailySummary', modules: FULL_MODULES },
      expectedCode: 'FV_OPS_CONCURRENCY_CONFLICT',
    },
    {
      name: '15. Disabled module (Lubricants or Credit Ledger)',
      error: new Error('Credit Ledger module is currently disabled by Super Admin.'),
      ctx: { role: 'admin', screen: 'creditLedger', targetModule: 'creditLedger', modules: DEFAULT_MODULE_CONFIG },
      expectedCode: 'FV_MOD_DISABLED',
    },
    {
      name: '16. RBAC permission denied',
      error: new AuthorizationError('Only Super Admin can access Report Configuration.'),
      ctx: { role: 'admin', screen: 'superAdmin', modules: FULL_MODULES },
      expectedCode: 'FV_RBAC_PERMISSION_DENIED',
    },
    {
      name: '17. Authentication invalid credentials',
      error: Object.assign(new Error('Firebase: Error (auth/invalid-credential).'), {
        code: 'auth/invalid-credential',
      }),
      ctx: { screen: 'login' },
      expectedCode: 'FV_AUTH_INVALID_CREDENTIALS',
    },
    {
      name: '18. Firestore permission denied',
      error: Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }),
      ctx: { role: 'super_admin', screen: 'superAdmin', modules: FULL_MODULES },
      expectedCode: 'FV_DB_PERMISSION_DENIED',
    },
    {
      name: '19. Cloud Function unavailable',
      error: Object.assign(
        new Error('Trusted backend Cloud Function updateStationModulesSuperAdminOnly is unavailable.'),
        { code: 'functions/unavailable' }
      ),
      ctx: { role: 'super_admin', screen: 'superAdmin', modules: FULL_MODULES },
      expectedCode: 'FV_FN_UNAVAILABLE',
    },
    {
      name: '20. Network offline / unexpected runtime error',
      error: Object.assign(new Error('Failed to fetch because client is offline.'), {
        code: 'auth/network-request-failed',
      }),
      ctx: { role: 'shift_operator', screen: 'dashboard', modules: FULL_MODULES },
      expectedCode: 'FV_NET_OFFLINE',
    },
  ];

  for (const sc of scenarios) {
    const guided = resolveGuidedError(sc.error, sc.ctx);
    assert.equal(guided.code, sc.expectedCode, `Scenario "${sc.name}" should classify as ${sc.expectedCode}`);
    assert.ok(guided.title.length > 5, `Scenario "${sc.name}" must have clear title`);
    assert.ok(guided.problem.length > 10, `Scenario "${sc.name}" must explain what happened`);
    assert.ok(guided.reason.length > 10, `Scenario "${sc.name}" must explain why it happened`);
    assert.ok(guided.impact.length > 10, `Scenario "${sc.name}" must explain impact`);
    assert.ok(guided.steps.length >= 1, `Scenario "${sc.name}" must provide actionable steps`);
    assert.ok(guided.whereToFix.length > 3, `Scenario "${sc.name}" must state where to fix`);
    assert.ok(guided.requiredRole.length > 3, `Scenario "${sc.name}" must state required role`);
    assert.match(guided.refId, /^FV360-[A-Z0-9]+-[A-Z0-9]{4}$/, `Scenario "${sc.name}" must generate valid refId`);
  }

  // Also verify report export blocked & unexpected runtime fallback
  const rptErr = resolveGuidedError(new Error('Export blocked: Day must be CLOSED first.'), {
    role: 'owner',
    screen: 'reports',
    modules: FULL_MODULES,
  });
  assert.equal(rptErr.code, 'FV_RPT_EXPORT_BLOCKED');

  const unexpectedErr = resolveGuidedError(new Error('Cannot read properties of undefined'), {
    role: 'shift_operator',
    screen: 'dashboard',
    modules: FULL_MODULES,
  });
  assert.equal(unexpectedErr.code, 'FV_SYS_UNEXPECTED');

  // Verify every single catalog entry is well-formed
  for (const [code, entry] of Object.entries(ERROR_CATALOG)) {
    assert.equal(entry.code, code);
    assert.ok(entry.fixStepsAuthorized.length > 0, `${code} needs authorized steps`);
    assert.ok(entry.fixStepsUnauthorized.length > 0, `${code} needs unauthorized steps`);
  }
});

test('Role-Aware & RBAC-Safe Navigation: never exposes restricted Super Admin / Admin buttons to unauthorized roles', () => {
  // 1. Disabled module error: Super Admin gets direct "Open H. Modules" button; Admin & Operator MUST NOT!
  const modErrForSA = resolveGuidedError('Lubricants module is disabled.', {
    role: 'super_admin',
    screen: 'lubricants',
    targetModule: 'lubricants',
    modules: DEFAULT_MODULE_CONFIG,
  });
  assert.equal(modErrForSA.canCurrentUserFix, true);
  assert.equal(modErrForSA.navigationTarget?.screen, 'superAdmin');
  assert.equal(modErrForSA.navigationTarget?.adminTab, 'modules');

  for (const role of ['admin', 'owner', 'supervisor_manager', 'shift_operator'] as const) {
    const modErr = resolveGuidedError('Lubricants module is disabled.', {
      role,
      screen: 'lubricants',
      targetModule: 'lubricants',
      modules: DEFAULT_MODULE_CONFIG,
    });
    assert.equal(modErr.canCurrentUserFix, false, `${role} cannot enable disabled module`);
    assert.equal(modErr.navigationTarget, undefined, `${role} MUST NOT receive H. Modules navigation CTA`);
    assert.ok(
      modErr.steps.some((s) => /super admin/i.test(s)),
      `${role} should be guided to contact Super Admin`
    );
  }

  // 2. Unmapped nozzle error: Admin gets redirected to `admin` screen (NOT `superAdmin`) tab `dispensers`;
  // Super Admin gets `superAdmin` tab `dispensers`; Shift Operator gets NO admin button!
  const nozForAdmin = resolveGuidedError('Nozzle P1 is not linked to a tank.', {
    role: 'admin',
    screen: 'retail',
    nozzleLabel: 'P1',
    modules: FULL_MODULES,
  });
  assert.equal(nozForAdmin.canCurrentUserFix, true);
  assert.equal(nozForAdmin.navigationTarget?.screen, 'admin');
  assert.equal(nozForAdmin.navigationTarget?.adminTab, 'dispensers');

  const nozForSA = resolveGuidedError('Nozzle P1 is not linked to a tank.', {
    role: 'super_admin',
    screen: 'retail',
    nozzleLabel: 'P1',
    modules: FULL_MODULES,
  });
  assert.equal(nozForSA.navigationTarget?.screen, 'superAdmin');
  assert.equal(nozForSA.navigationTarget?.adminTab, 'dispensers');

  const nozForOp = resolveGuidedError('Nozzle P1 is not linked to a tank.', {
    role: 'shift_operator',
    screen: 'retail',
    nozzleLabel: 'P1',
    modules: FULL_MODULES,
  });
  assert.equal(nozForOp.canCurrentUserFix, false);
  assert.equal(nozForOp.navigationTarget, undefined, 'Shift Operator MUST NOT get Admin/Super Admin CTA');

  // 3. Report export blocked: Admin CANNOT get reportConfig link; Super Admin CAN!
  const rptForAdmin = resolveGuidedError('Export blocked by report settings.', {
    role: 'admin',
    screen: 'reports',
    modules: FULL_MODULES,
  });
  assert.equal(rptForAdmin.navigationTarget, undefined, 'Admin MUST NOT get Report Configuration CTA');

  const rptForSA = resolveGuidedError('Export blocked by report settings.', {
    role: 'super_admin',
    screen: 'reports',
    modules: FULL_MODULES,
  });
  assert.equal(rptForSA.navigationTarget?.screen, 'superAdmin');
  assert.equal(rptForSA.navigationTarget?.adminTab, 'reportConfig');
});

test('Sanitization & PII Redaction: strips stack traces, JWTs, API keys, passwords, emails, and phone numbers', () => {
  const rawSensitive = [
    'FirebaseError: Auth failed for kumar.selva.c@gmail.com phone +919840012345',
    'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456',
    'apiKey=AIzaSyD-1234567890abcdefghijklmnop password=SuperSecret123!',
    '    at handleSubmit (/src/screens/SuperAdminScreen.tsx:412:19)',
    '    at Object.invokeGuardedCallback (react-dom.js:100:5)',
  ].join('\n');

  const clean = sanitizeDiagnosticText(rawSensitive);
  assert.ok(!clean.includes('kumar.selva.c@gmail.com'), 'Email must be redacted');
  assert.ok(!clean.includes('9840012345'), 'Phone number must be redacted');
  assert.ok(!clean.includes('eyJhbGci'), 'JWT must be redacted');
  assert.ok(!clean.includes('AIzaSyD'), 'API key must be redacted');
  assert.ok(!clean.includes('SuperSecret123!'), 'Password must be redacted');
  assert.ok(!clean.includes('SuperAdminScreen.tsx'), 'Stack trace lines must be stripped');
  assert.ok(clean.includes('[REDACTED_EMAIL]'));
  assert.ok(clean.includes('[REDACTED_PHONE]'));
  assert.ok(clean.includes('[REDACTED_API_KEY]') || clean.includes('[REDACTED]'));
});

test('Backend & Callable Error Reporting: clearly distinguishes all 8 failure categories and never stamps INVALID_STATE_TRANSITION on backend/config errors', () => {
  const ctx = {
    role: 'super_admin' as const,
    screen: 'superAdmin' as const,
    operation: 'updateStationModulesSuperAdminOnly',
    modules: DEFAULT_MODULE_CONFIG,
  };

  // 1. Permission denied (RBAC)
  const permDenied = resolveGuidedError(
    new AuthorizationError('Only Super Admin may modify H. Modules toggles.'),
    ctx
  );
  assert.equal(permDenied.code, 'FV_RBAC_PERMISSION_DENIED');
  assert.notEqual(permDenied.technicalCode, 'INVALID_STATE_TRANSITION');

  // 2. Authentication failure (unauthenticated)
  const authReq = resolveGuidedError(
    new AuthenticationRequiredError('Authentication session required for updateStationModulesSuperAdminOnly.'),
    ctx
  );
  assert.equal(authReq.code, 'FV_AUTH_REQUIRED');
  assert.equal(authReq.technicalCode, 'UNAUTHENTICATED');

  // 3. Invalid station/module configuration (invalid-argument)
  const invalidCfg = resolveGuidedError(
    new InvalidConfigurationError('Unknown module key "bogusModule".'),
    ctx
  );
  assert.equal(invalidCfg.code, 'FV_CFG_INVALID_STATION_CONFIG');
  assert.equal(invalidCfg.technicalCode, 'INVALID_ARGUMENT');
  assert.ok(!invalidCfg.diagnosticSummary.includes('INVALID_STATE_TRANSITION'));

  // 4. Genuine invalid state transition (failed-precondition / StateTransitionError)
  const badState = resolveGuidedError(
    new StateTransitionError('Only SUBMITTED shifts can be approved.'),
    { role: 'supervisor_manager', screen: 'retail', operation: 'transitionRetailShiftState', modules: FULL_MODULES }
  );
  assert.equal(badState.code, 'FV_OPS_INVALID_TRANSITION');
  assert.equal(badState.technicalCode, 'INVALID_STATE_TRANSITION');

  // 5. Network failure
  const netFail = resolveGuidedError(
    new BackendFunctionError('updateStationModulesSuperAdminOnly', 'network-request-failed', 'Failed to fetch'),
    ctx
  );
  assert.equal(netFail.code, 'FV_NET_OFFLINE');
  assert.ok(!netFail.diagnosticSummary.includes('INVALID_STATE_TRANSITION'));

  // 6. Cloud Function unavailable / not deployed (not-found / unimplemented / unavailable / not-configured)
  for (const unavailCode of ['functions/not-found', 'functions/unimplemented', 'functions/unavailable', 'functions/not-configured']) {
    const fnUnavail = resolveGuidedError(
      new BackendFunctionError(
        'updateStationModulesSuperAdminOnly',
        unavailCode,
        `Trusted backend operation "updateStationModulesSuperAdminOnly" failed (${unavailCode}).`
      ),
      ctx
    );
    assert.equal(fnUnavail.code, 'FV_FN_UNAVAILABLE', `${unavailCode} must map to FV_FN_UNAVAILABLE`);
    assert.equal(fnUnavail.technicalCode, unavailCode);
    assert.ok(!fnUnavail.diagnosticSummary.includes('INVALID_STATE_TRANSITION'));
  }

  // 7. Firestore transaction failure (functions/aborted without version conflict)
  const txAbort = resolveGuidedError(
    new BackendFunctionError(
      'updateStationModulesSuperAdminOnly',
      'functions/aborted',
      'Firestore transaction aborted due to contention.'
    ),
    ctx
  );
  assert.equal(txAbort.code, 'FV_DB_TRANSACTION_FAILED');
  assert.equal(txAbort.technicalCode, 'functions/aborted');
  assert.ok(!txAbort.diagnosticSummary.includes('INVALID_STATE_TRANSITION'));

  // 8. Cloud Function internal / unexpected error (functions/internal)
  const fnInternal = resolveGuidedError(
    new BackendFunctionError(
      'updateStationModulesSuperAdminOnly',
      'functions/internal',
      'Trusted backend operation "updateStationModulesSuperAdminOnly" failed (functions/internal): internal'
    ),
    ctx
  );
  assert.equal(fnInternal.code, 'FV_FN_INTERNAL_ERROR');
  assert.equal(fnInternal.technicalCode, 'functions/internal');
  assert.ok(fnInternal.diagnosticSummary.includes('fn=updateStationModulesSuperAdminOnly'));
  assert.ok(!fnInternal.diagnosticSummary.includes('INVALID_STATE_TRANSITION'));
  assert.notEqual(fnInternal.code, 'FV_FN_UNAVAILABLE', 'functions/internal must be distinguished from generic FV_FN_UNAVAILABLE');
});
