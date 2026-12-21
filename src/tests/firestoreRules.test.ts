import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'fuelvision360-rules-test';
const STATION_ID = 'station-main';
let testEnv: RulesTestEnvironment;

test.before(async () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

test.after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = serverTimestamp();

    const users = [
      { uid: 'op_uid', role: 'shift_operator', email: 'op@durai.in', displayName: 'Shift Op' },
      { uid: 'sup_uid', role: 'supervisor_manager', email: 'sup@durai.in', displayName: 'Supervisor' },
      { uid: 'own_uid', role: 'owner', email: 'owner@durai.in', displayName: 'Owner' },
      { uid: 'adm_uid', role: 'admin', email: 'admin@durai.in', displayName: 'Admin' },
      { uid: 'sa_uid', role: 'super_admin', email: 'sa@durai.in', displayName: 'Super Admin' },
    ];
    for (const u of users) {
      await setDoc(doc(db, 'users', u.uid), {
        ...u,
        stationId: STATION_ID,
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    await setDoc(doc(db, 'stationConfig', STATION_ID), {
      stationId: STATION_ID,
      modules: { dashboard: true, retail: true, lubricants: false },
      currency: 'INR',
      currencySymbol: '₹',
      dateFormat: 'DD-MM-YYYY',
      reportFooterNote: 'Initial footer',
      updatedAt: now,
      updatedBy: 'sa_uid',
    });

    await setDoc(doc(db, 'retailTransactions', 'rtx_submitted'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      shiftId: 'shift_1',
      shiftName: 'Morning',
      operatorName: 'Shift Op',
      status: 'submitted',
      locked: false,
      totalMsLitres: 100,
      totalMsAmount: 10263,
      totalHsdLitres: 0,
      totalHsdAmount: 0,
      totalLitres: 100,
      totalAmount: 10263,
      readingCount: 1,
      createdAt: now,
      createdBy: 'op_uid',
      updatedAt: now,
      updatedBy: 'op_uid',
    });

    await setDoc(doc(db, 'retailTransactions', 'rtx_approved'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      shiftId: 'shift_2',
      shiftName: 'Evening',
      operatorName: 'Shift Op',
      status: 'approved',
      locked: true,
      totalMsLitres: 200,
      totalMsAmount: 20526,
      totalHsdLitres: 0,
      totalHsdAmount: 0,
      totalLitres: 200,
      totalAmount: 20526,
      readingCount: 1,
      unlockHistory: [],
      createdAt: now,
      createdBy: 'op_uid',
      updatedAt: now,
      updatedBy: 'sup_uid',
    });

    await setDoc(doc(db, 'auditLogs', 'aud_1'), {
      stationId: STATION_ID,
      action: 'seed',
      entityType: 'station',
      entityId: STATION_ID,
      summary: 'Seeded record',
      actorUid: 'sa_uid',
      actorName: 'Super Admin',
      createdAt: now,
    });
  });
});

function authedDb(uid: string, email: string, emailVerified = true) {
  return testEnv
    .authenticatedContext(uid, { email, email_verified: emailVerified })
    .firestore();
}

test('Firestore Rules: denies unauthenticated access and unknown collections', async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(unauth, 'stationConfig', STATION_ID)));

  const sa = authedDb('sa_uid', 'sa@durai.in');
  await assertFails(setDoc(doc(sa, 'unknownCollection', 'x1'), { foo: 'bar' }));
});

test('Firestore Rules: Admin matches Super Admin on Report Config, Error Logs & Reference Loaders, but CANNOT modify H. Modules or Admin own access', async () => {
  const adminDb = authedDb('adm_uid', 'admin@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');

  // Admin updating general setting (reportFooterNote) keeping modules identical -> ALLOWED
  await assertSucceeds(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      reportFooterNote: 'Updated by Admin',
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin attempting to toggle H. Modules (`modules.lubricants = true`) -> DENIED!
  await assertFails(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, lubricants: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Super Admin toggling H. Modules -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, lubricants: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // Admin attempting to toggle Admin tab visibility (`adminTabVisibility`) -> DENIED!
  await assertFails(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      adminTabVisibility: { products: false },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Super Admin toggling Admin tab visibility & full roleModuleAccess -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      adminTabVisibility: { products: false, lubricantsCatalog: false },
      roleModuleAccess: {
        shift_operator: { 'screen:reports': false },
        admin: { 'adminTab:products': false, 'adminTab:lubricantsCatalog': false },
      },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // Admin updating roleModuleAccess for lower roles (keeping admin unchanged) -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      roleModuleAccess: {
        shift_operator: { 'screen:reports': false, 'screen:expenses': false },
        supervisor_manager: { 'screen:lubricants': false },
        admin: { 'adminTab:products': false, 'adminTab:lubricantsCatalog': false },
      },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin attempting to re-enable Admin's own column in roleModuleAccess -> DENIED!
  await assertFails(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      roleModuleAccess: {
        shift_operator: { 'screen:reports': false },
        admin: { 'adminTab:products': true, 'adminTab:lubricantsCatalog': true },
      },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin editing Report Configuration -> ALLOWED (Correction 1: Admin = Super Admin except H. Modules)
  const validReportConfig = {
    reportId: 'daily_sales',
    stationId: STATION_ID,
    reportName: '1. Daily Sales Report',
    category: 'Sales',
    enabled: true,
    visible: true,
    allowedRoles: ['super_admin', 'admin', 'owner', 'supervisor_manager'],
    defaultExportFormat: 'excel',
    availableExportFormats: ['excel', 'pdf', 'csv', 'print'],
    requiredApprovalState: 'none',
    configVersion: 1,
    updatedAt: serverTimestamp(),
  };
  await assertSucceeds(
    setDoc(doc(adminDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      updatedBy: 'adm_uid',
    })
  );
  // Owner attempting to edit Report Configuration -> DENIED!
  await assertFails(
    setDoc(doc(ownDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      updatedBy: 'own_uid',
    })
  );
  // Super Admin updating Report Configuration (must increment configVersion 1 -> 2) -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(saDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      configVersion: 2,
      updatedBy: 'sa_uid',
    })
  );

  // Staff can append to errorLogs; Admin & Super Admin can read/delete; Owner CANNOT read/delete!
  const opDb = authedDb('op_uid', 'op@durai.in');
  await assertSucceeds(
    setDoc(doc(opDb, 'errorLogs', 'err_1'), {
      id: 'err_1',
      stationId: STATION_ID,
      screen: 'expenses',
      severity: 'error',
      message: 'Test error',
      actorUid: 'op_uid',
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(getDoc(doc(ownDb, 'errorLogs', 'err_1')));
  await assertFails(deleteDoc(doc(ownDb, 'errorLogs', 'err_1')));
  await assertSucceeds(getDoc(doc(adminDb, 'errorLogs', 'err_1')));
  await assertSucceeds(getDoc(doc(saDb, 'errorLogs', 'err_1')));
  await assertSucceeds(deleteDoc(doc(adminDb, 'errorLogs', 'err_1')));

  // Admin writing Reference Loader history & Baseline Reference -> ALLOWED (Owner DENIED)!
  await assertFails(
    setDoc(doc(ownDb, 'loaderExecutionHistory', 'ldr_own'), {
      stationId: STATION_ID,
      operation: 'import_17_dec_2026_workbook_baseline',
      actorUid: 'own_uid',
    })
  );
  await assertSucceeds(
    setDoc(doc(adminDb, 'loaderExecutionHistory', 'ldr_adm'), {
      stationId: STATION_ID,
      operation: 'import_17_dec_2026_workbook_baseline',
      actorUid: 'adm_uid',
    })
  );
  await assertSucceeds(
    setDoc(doc(adminDb, 'baselineReferences', 'base_adm'), {
      stationId: STATION_ID,
      importedBy: 'adm_uid',
    })
  );
  await assertSucceeds(
    setDoc(doc(saDb, 'loaderExecutionHistory', 'ldr_1'), {
      stationId: STATION_ID,
      operation: 'import_17_dec_2026_workbook_baseline',
      actorUid: 'sa_uid',
    })
  );
});

test('Firestore Rules: Admin cannot escalate to or tamper with Super Admin in staff or users collections', async () => {
  const adminDb = authedDb('adm_uid', 'admin@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Admin can create a shift_operator in shared `staff` collection -> ALLOWED
  await assertSucceeds(
    setDoc(doc(adminDb, 'staff', 'stf_op1'), {
      staffId: 'stf_op1',
      stationId: STATION_ID,
      staffName: 'Karthik R',
      normalizedStaffName: 'karthik r',
      role: 'shift_operator',
      phone: '9840012345',
      staffCode: 'DEF-02',
      isActive: true,
      recordVersion: 1,
      createdAt: serverTimestamp(),
      createdBy: 'adm_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin CANNOT create a super_admin staff member -> DENIED!
  await assertFails(
    setDoc(doc(adminDb, 'staff', 'stf_sa_fake'), {
      staffId: 'stf_sa_fake',
      stationId: STATION_ID,
      staffName: 'Escalated Admin',
      normalizedStaffName: 'escalated admin',
      role: 'super_admin',
      phone: '',
      staffCode: 'DEF-99',
      isActive: true,
      recordVersion: 1,
      createdAt: serverTimestamp(),
      createdBy: 'adm_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin CANNOT promote an operator user to super_admin -> DENIED!
  await assertFails(
    updateDoc(doc(adminDb, 'users', 'op_uid'), {
      role: 'super_admin',
      updatedAt: serverTimestamp(),
    })
  );

  // Physical delete of staff is DENIED even for Super Admin
  await assertFails(deleteDoc(doc(saDb, 'staff', 'stf_op1')));
});

test('Firestore Rules: Shift Operator cannot approve or edit approved shifts; approved shifts hard-locked', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const supDb = authedDb('sup_uid', 'sup@durai.in');

  // Operator trying to approve submitted shift -> DENIED!
  await assertFails(
    updateDoc(doc(opDb, 'retailTransactions', 'rtx_submitted'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Supervisor approving operator's submitted shift -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(supDb, 'retailTransactions', 'rtx_submitted'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Direct edit on APPROVED shift by Supervisor or Operator -> DENIED!
  await assertFails(
    updateDoc(doc(supDb, 'retailTransactions', 'rtx_approved'), {
      totalAmount: 999999,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Deleting an APPROVED shift -> DENIED!
  await assertFails(deleteDoc(doc(supDb, 'retailTransactions', 'rtx_approved')));
});

test('Firestore Rules: Digital collections must start PENDING, UTR registry is create-only, and auditLogs are immutable', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Operator trying to create an already-SETTLED digital payment -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'collections', 'col_auto_settled'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      paymentModeId: 'pm_upi',
      paymentModeName: 'UPI',
      modeCategory: 'digital',
      amount: 5000,
      settlementStatus: 'settled',
      status: 'active',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Operator creating PENDING digital payment -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(opDb, 'collections', 'col_pending_1'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      paymentModeId: 'pm_upi',
      paymentModeName: 'UPI',
      modeCategory: 'digital',
      amount: 5000,
      settlementStatus: 'pending',
      status: 'active',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // UTR Registry create-only: first succeeds, overwrite/delete fails!
  await assertSucceeds(
    setDoc(doc(saDb, 'utrRegistry', `${STATION_ID}_UTR100`), {
      stationId: STATION_ID,
      normalizedUtr: 'UTR100',
      entityId: 'col_pending_1',
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(saDb, 'utrRegistry', `${STATION_ID}_UTR100`), {
      entityId: 'col_other',
    })
  );
  await assertFails(deleteDoc(doc(saDb, 'utrRegistry', `${STATION_ID}_UTR100`)));

  // Audit Logs immutable even for Super Admin!
  await assertFails(
    updateDoc(doc(saDb, 'auditLogs', 'aud_1'), { summary: 'tampered' })
  );
  await assertFails(deleteDoc(doc(saDb, 'auditLogs', 'aud_1')));
});

test('Bootstrap: Initialize Station Master Data succeeds with legacy data present and never overwrites existing records', async () => {
  const { initializeDefaultStationMasterData } = await import('../services/firestoreService');

  // Simulate legacy records left by an earlier prototype version (no `stations` doc yet)
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'fuelRateHistory', 'rate_init_ms'), {
      stationId: STATION_ID,
      productId: 'prod_ms',
      productCode: 'MS',
      rate: 101.5,
      effectiveDate: '2026-12-01',
      createdAt: serverTimestamp(),
      createdBy: 'legacy_uid',
    });
    await setDoc(doc(db, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      reportId: 'daily_sales',
      stationId: STATION_ID,
      reportName: 'Daily Sales Report',
      configVersion: 3,
    });
  });

  // Bootstrapped Super Admin (verified Google account) — no users/{uid} doc required
  const bootstrapDb = testEnv
    .authenticatedContext('kumar_uid', { email: 'kumar.selva.c@gmail.com', email_verified: true })
    .firestore();

  await assertSucceeds(
    initializeDefaultStationMasterData(
      'kumar_uid',
      'Selva Kumar',
      STATION_ID,
      'super_admin',
      bootstrapDb as unknown as Parameters<typeof initializeDefaultStationMasterData>[4]
    )
  );

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const station = await getDoc(doc(db, 'stations', STATION_ID));
    if (!station.exists()) throw new Error('stations doc was not created');
    const legacyRate = await getDoc(doc(db, 'fuelRateHistory', 'rate_init_ms'));
    if (legacyRate.data()?.rate !== 101.5) throw new Error('legacy fuel rate history was overwritten');
    const legacyCfg = await getDoc(doc(db, 'reportConfigurations', `${STATION_ID}_daily_sales`));
    if (legacyCfg.data()?.configVersion !== 3) throw new Error('existing report configuration was overwritten');
    const tank = await getDoc(doc(db, 'tanks', 'tank_ms_1'));
    if (!tank.exists()) throw new Error('missing master tank was not created');
  });

  // Running again is idempotent (all docs exist -> only an audit record is written)
  await assertSucceeds(
    initializeDefaultStationMasterData(
      'kumar_uid',
      'Selva Kumar',
      STATION_ID,
      'super_admin',
      bootstrapDb as unknown as Parameters<typeof initializeDefaultStationMasterData>[4]
    )
  );
});

test('Firestore Rules: Closed-day immutability & businessDate immutability protect previous closed business dates', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = serverTimestamp();
    await setDoc(doc(db, 'dailyClosings', `${STATION_ID}_2026-12-16`), {
      stationId: STATION_ID,
      businessDate: '2026-12-16',
      status: 'closed',
      locked: true,
      createdBy: 'sup_uid',
      createdAt: now,
      updatedAt: now,
      updatedBy: 'own_uid',
    });
  });

  const opDb = authedDb('op_uid', 'op@durai.in');
  const admDb = authedDb('adm_uid', 'admin@durai.in');
  const supDb = authedDb('sup_uid', 'sup@durai.in');

  // Creating a collection on a CLOSED business date (2026-12-16) -> DENIED even for Admin!
  await assertFails(
    setDoc(doc(admDb, 'collections', 'col_closed_day'), {
      stationId: STATION_ID,
      businessDate: '2026-12-16',
      paymentModeId: 'pm_cash',
      paymentModeName: 'Cash',
      modeCategory: 'cash',
      amount: 1000,
      settlementStatus: 'settled',
      status: 'active',
      createdAt: serverTimestamp(),
      createdBy: 'adm_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Creating an expense on a CLOSED business date -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'expenses', 'exp_closed_day'), {
      stationId: STATION_ID,
      businessDate: '2026-12-16',
      amount: 500,
      status: 'draft',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Creating a petty cash movement on a CLOSED business date -> DENIED!
  await assertFails(
    setDoc(doc(supDb, 'pettyCashMovements', 'pcm_closed_day'), {
      stationId: STATION_ID,
      businessDate: '2026-12-16',
      movementType: 'replenishment',
      amount: 1000,
      reason: 'Closed day test',
      status: 'submitted',
      createdAt: serverTimestamp(),
      createdBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Attempting to mutate businessDate on an existing open-day record -> DENIED!
  await assertFails(
    updateDoc(doc(supDb, 'retailTransactions', 'rtx_submitted'), {
      businessDate: '2026-12-18',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
});

test('Firestore Rules: Strict Daily Closing Lifecycle (OPEN -> SUBMITTED -> CLOSED -> VERIFIED) & Verified Snapshot Preservation', async () => {
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const admDb = authedDb('adm_uid', 'admin@durai.in');
  const closingDocId = `${STATION_ID}_2026-12-18`;

  // 1. Direct create as CLOSED or VERIFIED -> DENIED!
  await assertFails(
    setDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      stationId: STATION_ID,
      businessDate: '2026-12-18',
      status: 'closed',
      createdBy: 'own_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 2. Create as OPEN -> ALLOWED
  await assertSucceeds(
    setDoc(doc(supDb, 'dailyClosings', closingDocId), {
      stationId: STATION_ID,
      businessDate: '2026-12-18',
      status: 'open',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 3. Skipping OPEN -> CLOSED -> DENIED!
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'own_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 4. OPEN -> SUBMITTED (by Supervisor) -> ALLOWED
  await assertSucceeds(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'submitted',
      submittedBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 5. Separation of Duties: Supervisor who submitted CANNOT self-close! -> DENIED
  await assertFails(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 6. Skipping SUBMITTED -> VERIFIED -> DENIED!
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'verified',
      verifiedSnapshot: { expectedCash: 1000, actualCash: 1000, cashDifference: 0 },
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 7. SUBMITTED -> CLOSED (by Owner, different from submitter) -> ALLOWED
  await assertSucceeds(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'own_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 8. CLOSED -> VERIFIED without verifiedSnapshot -> DENIED!
  await assertFails(
    updateDoc(doc(admDb, 'dailyClosings', closingDocId), {
      status: 'verified',
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // 9. CLOSED -> VERIFIED (by Admin, different from closedBy Owner, with verifiedSnapshot) -> ALLOWED
  const snapshot = {
    verifiedAt: '2026-12-18T18:00:00Z',
    verifiedBy: 'adm_uid',
    recordVersion: 4,
    expectedCash: 65393.55,
    actualCash: 65253.12,
    cashDifference: -140.43,
  };
  await assertSucceeds(
    updateDoc(doc(admDb, 'dailyClosings', closingDocId), {
      status: 'verified',
      verifiedSnapshot: snapshot,
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // 10. Reopening VERIFIED without mandatory reason -> DENIED!
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'open',
      reopenReason: 'fix',
      verifiedSnapshot: snapshot,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 11. Reopening VERIFIED while tampering/erasing verifiedSnapshot -> DENIED!
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'open',
      reopenReason: 'Authorized post-audit correction for credit entry',
      verifiedSnapshot: { ...snapshot, actualCash: 999999 },
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 12. Reopening VERIFIED with valid reason AND preserved verifiedSnapshot -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'open',
      reopenReason: 'Authorized post-audit correction for credit entry',
      verifiedSnapshot: snapshot,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
});

test('Firestore Rules: Cash Denomination math check rejects tampered totals & accepts paise looseCoinsAmount (₹65,253.12)', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const baseCounts = {
    d500: 98, // 49,000
    d200: 0,
    d100: 0,
    d50: 0,
    d20: 0,
    d10: 0,
    d5: 0,
    d2: 0,
    d1: 0,
    looseCoinsAmount: 16253.12, // exact workbook loose coins -> total 65,253.12
  };

  // Tampered physicalCashTotal (trying to force match expected cash 65,393.55 instead of 65,253.12) -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'cashDenominations', `${STATION_ID}_2026-12-17`), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      counts: baseCounts,
      physicalCashTotal: 65393.55,
      status: 'submitted',
      locked: false,
      createdBy: 'op_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Exact denomination + paise loose coins total (49,000 + 16,253.12 = 65,253.12) -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(opDb, 'cashDenominations', `${STATION_ID}_2026-12-17`), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      counts: baseCounts,
      physicalCashTotal: 65253.12,
      status: 'submitted',
      locked: false,
      createdBy: 'op_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );
});

test('Firestore Rules: Cross-station isolation & Deactivated user with stale custom claims are blocked', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = serverTimestamp();
    await setDoc(doc(db, 'users', 'other_station_uid'), {
      uid: 'other_station_uid',
      role: 'admin',
      email: 'other@otherstation.in',
      displayName: 'Other Station Admin',
      stationId: 'station-other',
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'users', 'deactivated_uid'), {
      uid: 'deactivated_uid',
      role: 'super_admin',
      email: 'deact@durai.in',
      displayName: 'Deactivated User',
      stationId: STATION_ID,
      active: false, // LIVE Firestore active=false!
      createdAt: now,
      updatedAt: now,
    });
  });

  // Cross-station Admin cannot read or write station-main data!
  const otherDb = authedDb('other_station_uid', 'other@otherstation.in');
  await assertFails(getDoc(doc(otherDb, 'stationConfig', STATION_ID)));
  await assertFails(getDoc(doc(otherDb, 'retailTransactions', 'rtx_submitted')));

  // Deactivated user holding STALE super_admin custom claim in token -> DENIED everywhere!
  const staleDeactDb = testEnv
    .authenticatedContext('deactivated_uid', {
      email: 'deact@durai.in',
      email_verified: true,
      role: 'super_admin',
      stationId: STATION_ID,
    })
    .firestore();
  await assertFails(getDoc(doc(staleDeactDb, 'stationConfig', STATION_ID)));
  await assertFails(
    setDoc(doc(staleDeactDb, 'expenses', 'exp_deact'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      amount: 100,
      status: 'draft',
      createdBy: 'deactivated_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'deactivated_uid',
    })
  );
});

test('Firestore Rules: Audit log forgery prevention (server_function spoofing & actor impersonation blocked)', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');

  // Spoofing server_function auditSource from client -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'auditLogs', 'aud_forged_server'), {
      stationId: STATION_ID,
      action: 'approve_shift',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Forged server audit',
      actorUid: 'op_uid',
      actorName: 'Shift Op',
      actorRole: 'shift_operator',
      auditSource: 'server_function',
      createdAt: serverTimestamp(),
    })
  );

  // Spoofing another actorUid -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'auditLogs', 'aud_forged_uid'), {
      stationId: STATION_ID,
      action: 'approve_shift',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Impersonated Owner',
      actorUid: 'own_uid',
      actorName: 'Owner',
      actorRole: 'owner',
      auditSource: 'client_fallback',
      createdAt: serverTimestamp(),
    })
  );

  // Spoofing higher actorRole -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'auditLogs', 'aud_forged_role'), {
      stationId: STATION_ID,
      action: 'approve_shift',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Role spoof',
      actorUid: 'op_uid',
      actorName: 'Shift Op',
      actorRole: 'super_admin',
      auditSource: 'client_fallback',
      createdAt: serverTimestamp(),
    })
  );

  // Legitimate client fallback audit log with matching actorUid & actorRole -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(opDb, 'auditLogs', 'aud_valid_client'), {
      stationId: STATION_ID,
      action: 'save_draft',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Operator saved draft shift',
      actorUid: 'op_uid',
      actorName: 'Shift Op',
      actorRole: 'shift_operator',
      auditSource: 'client_fallback',
      createdAt: serverTimestamp(),
    })
  );
});

test('Firestore Rules: Disabled Lubricants module blocks writes at Firestore layer; Separation of Duties blocks self-approval', async () => {
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Lubricants is disabled by default (`modules.lubricants: false`) -> write MUST FAIL!
  await assertFails(
    setDoc(doc(supDb, 'lubricantTransactions', 'lube_tx_blocked'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      productId: 'lube_1',
      quantity: 1,
      status: 'draft',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Super Admin enables Lubricants -> now valid lubricant write succeeds!
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, lubricants: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );
  await assertSucceeds(
    setDoc(doc(supDb, 'lubricantTransactions', 'lube_tx_allowed'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      productId: 'lube_1',
      quantity: 1,
      status: 'submitted',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Separation of Duties: Supervisor who created lube_tx_allowed CANNOT self-approve! -> DENIED
  await assertFails(
    updateDoc(doc(supDb, 'lubricantTransactions', 'lube_tx_allowed'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  // Owner approving Supervisor's submitted lubricant tx -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(ownDb, 'lubricantTransactions', 'lube_tx_allowed'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // Petty cash movement lifecycle (open day): create submitted -> self-approve DENIED -> peer approve ALLOWED!
  await assertSucceeds(
    setDoc(doc(supDb, 'pettyCashMovements', 'pcm_1'), {
      stationId: STATION_ID,
      businessDate: '2026-12-17',
      movementType: 'replenishment',
      amount: 2000,
      reason: 'Owner cash float replenishment',
      status: 'submitted',
      locked: false,
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertFails(
    updateDoc(doc(supDb, 'pettyCashMovements', 'pcm_1'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(ownDb, 'pettyCashMovements', 'pcm_1'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
});
