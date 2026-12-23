import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  where,
} from 'firebase/firestore';
import { getStationTodayISO } from '../utils/calculations';

const PROJECT_ID = 'master-woodland-ww2pc';
const STATION_ID = 'station-main';
const TODAY_IST = getStationTodayISO('Asia/Kolkata');
const PAST_DATE_NO_CLOSING = '2026-12-10';
const CLOSED_PAST_DATE = '2026-12-16';
const FUTURE_DATE = '2099-01-01';
let testEnv: RulesTestEnvironment;

test.before(async () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8085,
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
      timeZone: 'Asia/Kolkata',
      allowFutureDates: false,
      reportFooterNote: 'Initial footer',
      updatedAt: now,
      updatedBy: 'sa_uid',
    });

    await setDoc(doc(db, 'tanks', 'tank_ms_1'), {
      id: 'tank_ms_1',
      stationId: STATION_ID,
      name: 'MS Tank 1',
      productId: 'prod_ms',
      productCode: 'MS',
      capacityLitres: 20000,
      openingBookStock: 5000,
      active: true,
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'creditCustomers', 'cust_1'), {
      customerId: 'cust_1',
      stationId: STATION_ID,
      displayName: 'ABC Fleet Logistics',
      normalizedName: 'abc fleet logistics',
      isActive: true,
      ledgerVersion: 1,
      cachedOutstandingBalance: 1000,
      createdAt: now,
      createdBy: 'sa_uid',
      updatedAt: now,
      updatedBy: 'sa_uid',
    });

    await setDoc(doc(db, 'retailTransactions', 'rtx_submitted'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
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
      businessDate: TODAY_IST,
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
      auditSource: 'server_function',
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

test('Firestore Rules (Defect 16): Admin has full functional parity with Super Admin EXCEPT H. Modules and Super Admin identity controls', async () => {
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

  // Admin CAN update adminTabVisibility & roleModuleAccess for non-exclusive tabs EXCEPT super_admin, modules, and reportConfig
  await assertSucceeds(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      adminTabVisibility: { products: true, errorLog: true },
      roleModuleAccess: {
        shift_operator: { 'screen:reports': false },
        supervisor_manager: { 'screen:lubricants': false },
        admin: { 'adminTab:products': true, 'adminTab:errorLog': true },
      },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin attempting to tamper with super_admin key inside roleModuleAccess -> DENIED!
  await assertFails(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      roleModuleAccess: {
        super_admin: { 'adminTab:modules': false },
      },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Admin attempting to grant reportConfig or modules via stationConfig -> DENIED
  await assertFails(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      adminTabVisibility: { reportConfig: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );
  await assertFails(
    updateDoc(doc(adminDb, 'stationConfig', STATION_ID), {
      roleModuleAccess: { admin: { 'adminTab:reportConfig': true } },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // Report Configuration -> STRICTLY Super Admin ONLY (Admin, Owner, Supervisor, Operator DENIED both reads and writes!)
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
  await assertFails(
    setDoc(doc(adminDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      updatedBy: 'adm_uid',
    })
  );
  await assertFails(
    setDoc(doc(ownDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      updatedBy: 'own_uid',
    })
  );
  await assertSucceeds(
    setDoc(doc(saDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      updatedBy: 'sa_uid',
    })
  );
  // Super Admin can read & update; Admin and Owner are DENIED both get and update!
  await assertSucceeds(getDoc(doc(saDb, 'reportConfigurations', `${STATION_ID}_daily_sales`)));
  await assertSucceeds(
    setDoc(doc(saDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      configVersion: 2,
      updatedBy: 'sa_uid',
    })
  );
  await assertFails(getDoc(doc(adminDb, 'reportConfigurations', `${STATION_ID}_daily_sales`)));
  await assertFails(getDoc(doc(ownDb, 'reportConfigurations', `${STATION_ID}_daily_sales`)));
  await assertFails(
    setDoc(doc(adminDb, 'reportConfigurations', `${STATION_ID}_daily_sales`), {
      ...validReportConfig,
      configVersion: 3,
      updatedBy: 'adm_uid',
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
});

test('Firestore Rules (Defect 3): Blocks unrestricted shift_operator self-provisioning & blocks Admin Super Admin escalation', async () => {
  const adminDb = authedDb('adm_uid', 'admin@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');
  // Random verified user attempting to self-provision into station-main -> DENIED!
  const strangerDb = authedDb('stranger_uid', 'stranger@gmail.com', true);
  await assertFails(
    setDoc(doc(strangerDb, 'users', 'stranger_uid'), {
      uid: 'stranger_uid',
      stationId: STATION_ID,
      email: 'stranger@gmail.com',
      displayName: 'Intruder',
      role: 'shift_operator',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Admin provisioning a valid non-super_admin user in same station -> ALLOWED
  await assertSucceeds(
    setDoc(doc(adminDb, 'users', 'new_op_uid'), {
      uid: 'new_op_uid',
      stationId: STATION_ID,
      email: 'newop@durai.in',
      displayName: 'New Operator',
      role: 'shift_operator',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Admin attempting to create a super_admin user -> DENIED!
  await assertFails(
    setDoc(doc(adminDb, 'users', 'fake_sa_uid'), {
      uid: 'fake_sa_uid',
      stationId: STATION_ID,
      email: 'fakesa@durai.in',
      displayName: 'Fake SA',
      role: 'super_admin',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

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

  // Admin CANNOT create a super_admin staff member or promote user to super_admin -> DENIED!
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
  await assertFails(
    updateDoc(doc(adminDb, 'users', 'op_uid'), {
      role: 'super_admin',
      updatedAt: serverTimestamp(),
    })
  );

  // Physical delete of staff is DENIED even for Super Admin
  await assertFails(deleteDoc(doc(saDb, 'staff', 'stf_op1')));
});

test('Firestore Rules (Defect 12): Shift Operator cannot approve; approved shifts hard-locked; Super Admin self-approval requires emergency reason', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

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

  // Direct edit or delete on APPROVED shift -> DENIED!
  await assertFails(
    updateDoc(doc(supDb, 'retailTransactions', 'rtx_approved'), {
      totalAmount: 999999,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertFails(deleteDoc(doc(supDb, 'retailTransactions', 'rtx_approved')));

  // Defect 12: Super Admin self-approval WITHOUT emergencySelfApproval + reason >= 10 chars -> DENIED!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'retailTransactions', 'rtx_sa_own'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      shiftId: 'shift_sa',
      shiftName: 'Night',
      operatorName: 'Super Admin',
      status: 'submitted',
      locked: false,
      totalMsLitres: 50,
      totalMsAmount: 5131.5,
      totalHsdLitres: 0,
      totalHsdAmount: 0,
      totalLitres: 50,
      totalAmount: 5131.5,
      readingCount: 1,
      createdAt: serverTimestamp(),
      createdBy: 'sa_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    });
  });

  await assertFails(
    updateDoc(doc(saDb, 'retailTransactions', 'rtx_sa_own'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );
  await assertFails(
    updateDoc(doc(saDb, 'retailTransactions', 'rtx_sa_own'), {
      status: 'approved',
      locked: true,
      emergencySelfApproval: true,
      emergencySelfApprovalReason: 'short',
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(saDb, 'retailTransactions', 'rtx_sa_own'), {
      status: 'approved',
      locked: true,
      emergencySelfApproval: true,
      emergencySelfApprovalReason: 'Emergency night audit solo shift closure',
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );
});

test('Firestore Rules (Defect 5): Collections changed-field whitelist blocks amount/mode tampering; UTR registry create-only', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Operator trying to create an already-SETTLED digital payment -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'collections', 'col_auto_settled'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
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

  // Operator creating PENDING digital payment on TODAY_IST -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(opDb, 'collections', 'col_pending_1'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      paymentModeId: 'pm_upi',
      paymentModeName: 'UPI',
      modeCategory: 'digital',
      amount: 5000,
      settlementStatus: 'pending',
      status: 'active',
      remarks: 'Initial UPI receipt',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Defect 5: Tampering financial amount, modeCategory, or non-whitelisted fields on update -> DENIED!
  await assertFails(
    updateDoc(doc(ownDb, 'collections', 'col_pending_1'), {
      amount: 1,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
  await assertFails(
    updateDoc(doc(ownDb, 'collections', 'col_pending_1'), {
      modeCategory: 'cash',
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
  await assertFails(
    updateDoc(doc(opDb, 'collections', 'col_pending_1'), {
      arbitraryInjectedField: 'hack',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Whitelisted unsettled metadata update (remarks/referenceNumber) -> ALLOWED!
  await assertSucceeds(
    updateDoc(doc(opDb, 'collections', 'col_pending_1'), {
      remarks: 'Updated slip note',
      referenceNumber: 'UPI-REF-7788',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Owner+ reversal with mandatory reversalReason & settlementStatus: 'reversed' -> ALLOWED (short reason DENIED)!
  await assertFails(
    updateDoc(doc(ownDb, 'collections', 'col_pending_1'), {
      status: 'reversed',
      settlementStatus: 'reversed',
      reversalReason: 'bad',
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(ownDb, 'collections', 'col_pending_1'), {
      status: 'reversed',
      settlementStatus: 'reversed',
      locked: true,
      reversalReason: 'Duplicate customer UPI entry reversed after bank check',
      reversedBy: 'own_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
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

  // Turn 2 Hardening: Direct digital settlement WITHOUT atomic utrRegistry creation -> DENIED!
  await assertSucceeds(
    setDoc(doc(opDb, 'collections', 'col_pending_utr'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      paymentModeId: 'pm_upi',
      paymentModeName: 'UPI',
      modeCategory: 'digital',
      amount: 2500,
      settlementStatus: 'pending',
      status: 'active',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );
  await assertFails(
    updateDoc(doc(ownDb, 'collections', 'col_pending_utr'), {
      settlementStatus: 'settled',
      bankSettlementRef: 'UTRBYPASS99',
      normalizedUtr: 'UTRBYPASS99',
      status: 'locked',
      settledBy: 'own_uid',
      settledByRole: 'owner',
      settledAt: serverTimestamp(),
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // Atomic batch creating utrRegistry + settling collection -> ALLOWED!
  const settleBatch = writeBatch(ownDb);
  settleBatch.set(doc(ownDb, 'utrRegistry', `${STATION_ID}_UTRATOMIC777`), {
    stationId: STATION_ID,
    normalizedUtr: 'UTRATOMIC777',
    entityId: 'col_pending_utr',
    createdAt: serverTimestamp(),
  });
  settleBatch.update(doc(ownDb, 'collections', 'col_pending_utr'), {
    settlementStatus: 'settled',
    bankSettlementRef: 'UTRATOMIC777',
    normalizedUtr: 'UTRATOMIC777',
    status: 'locked',
    settledBy: 'own_uid',
    settledByRole: 'owner',
    settledAt: serverTimestamp(),
    locked: true,
    updatedAt: serverTimestamp(),
    updatedBy: 'own_uid',
  });
  await assertSucceeds(settleBatch.commit());
});

test('Bootstrap: Initialize Station Master Data succeeds with legacy data present and never overwrites existing records', async () => {
  const { initializeDefaultStationMasterData } = await import('../services/firestoreService');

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
    assert.ok(station.exists(), 'stations doc was not created');
    const legacyRate = await getDoc(doc(db, 'fuelRateHistory', 'rate_init_ms'));
    assert.equal(legacyRate.data()?.rate, 101.5);
    const legacyCfg = await getDoc(doc(db, 'reportConfigurations', `${STATION_ID}_daily_sales`));
    assert.equal(legacyCfg.data()?.configVersion, 3);
  });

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

test('Firestore Rules (Defect 2): Blocks previous-day writes EVEN WITHOUT a dailyClosings doc, blocks future dates, and unlocks ONLY with audited reopenApproved', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const admDb = authedDb('adm_uid', 'admin@durai.in');
  const supDb = authedDb('sup_uid', 'sup@durai.in');

  // 1. Previous date with NO dailyClosings document -> MUST BE DENIED even for Admin!
  await assertFails(
    setDoc(doc(admDb, 'collections', 'col_past_no_closing'), {
      stationId: STATION_ID,
      businessDate: PAST_DATE_NO_CLOSING,
      paymentModeId: 'pm_cash',
      paymentModeName: 'Cash',
      modeCategory: 'cash',
      amount: 1000,
      settlementStatus: 'na',
      status: 'active',
      createdAt: serverTimestamp(),
      createdBy: 'adm_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );
  await assertFails(
    setDoc(doc(opDb, 'expenses', 'exp_past_no_closing'), {
      stationId: STATION_ID,
      businessDate: PAST_DATE_NO_CLOSING,
      amount: 500,
      status: 'draft',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // 2. Future date with allowFutureDates=false -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'expenses', 'exp_future'), {
      stationId: STATION_ID,
      businessDate: FUTURE_DATE,
      amount: 250,
      status: 'draft',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // 3. Closed past date -> DENIED!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'dailyClosings', `${STATION_ID}_${CLOSED_PAST_DATE}`), {
      stationId: STATION_ID,
      businessDate: CLOSED_PAST_DATE,
      status: 'closed',
      locked: true,
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    });
  });
  await assertFails(
    setDoc(doc(supDb, 'pettyCashMovements', 'pcm_closed_day'), {
      stationId: STATION_ID,
      businessDate: CLOSED_PAST_DATE,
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

  // 4. Server-authorized audited reopen (`status: 'open', reopenApproved: true`) -> historical correction ALLOWED!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'dailyClosings', `${STATION_ID}_${PAST_DATE_NO_CLOSING}`), {
      stationId: STATION_ID,
      businessDate: PAST_DATE_NO_CLOSING,
      status: 'open',
      reopenApproved: true,
      reopenReason: 'Audited correction authorized via Cloud Function',
      locked: false,
      createdBy: 'own_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    });
  });
  await assertSucceeds(
    setDoc(doc(opDb, 'expenses', 'exp_past_reopened'), {
      stationId: STATION_ID,
      businessDate: PAST_DATE_NO_CLOSING,
      amount: 500,
      status: 'draft',
      createdAt: serverTimestamp(),
      createdBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // 5. Mutating businessDate on an existing open-day record -> DENIED!
  await assertFails(
    updateDoc(doc(supDb, 'retailTransactions', 'rtx_submitted'), {
      businessDate: PAST_DATE_NO_CLOSING,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
});

test('Firestore Rules (Defect 4): Clients cannot forge CLOSED, VERIFIED, verifiedSnapshot, computedByServer, or reopenApproved on dailyClosings', async () => {
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');
  const closingDocId = `${STATION_ID}_${TODAY_IST}`;

  // 1. Direct create as CLOSED or with computedByServer/reopenApproved -> DENIED!
  await assertFails(
    setDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      status: 'closed',
      createdBy: 'own_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
  await assertFails(
    setDoc(doc(saDb, 'dailyClosings', closingDocId), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      status: 'open',
      reopenApproved: true,
      createdBy: 'sa_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // 2. Create as OPEN -> ALLOWED
  await assertSucceeds(
    setDoc(doc(supDb, 'dailyClosings', closingDocId), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      status: 'open',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 3. OPEN -> SUBMITTED (by Supervisor) -> ALLOWED
  await assertSucceeds(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'submitted',
      submittedBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 4. Client directly attempting SUBMITTED -> CLOSED or VERIFIED (forging client summary without server recomputation) -> DENIED even for Super Admin!
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'own_uid',
      expectedCash: 1,
      actualCash: 1,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
  await assertFails(
    updateDoc(doc(saDb, 'dailyClosings', closingDocId), {
      status: 'verified',
      computedByServer: true,
      verifiedSnapshot: { expectedCash: 1, actualCash: 1, cashDifference: 0 },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // 5. Client attempting to silently reopen a server-closed day -> DENIED (must invoke transitionDailyClosingState Cloud Function)!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await updateDoc(doc(ctx.firestore(), 'dailyClosings', closingDocId), {
      status: 'closed',
      locked: true,
      computedByServer: true,
    });
  });
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'open',
      reopenApproved: true,
      reopenReason: 'Attempted client bypass of server reopen',
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
});

test('Firestore Rules (Defect 8): Tanker Receipts enforce tank capacity on backend & require Owner+ for capacity exception review', async () => {
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');

  // 1. Normal submitted receipt EXCEEDING tank_ms_1 capacity (25,000 > 20,000 L) -> DENIED!
  await assertFails(
    setDoc(doc(supDb, 'tankerReceipts', 'rec_over_normal'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      tankId: 'tank_ms_1',
      productCode: 'MS',
      invoiceNumber: 'INV-OVER-1',
      quantityLitres: 25000,
      requiresExceptionReview: false,
      status: 'submitted',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 2. Normal submitted receipt within tank capacity (12,000 <= 20,000 L) -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(supDb, 'tankerReceipts', 'rec_valid_normal'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      tankId: 'tank_ms_1',
      productCode: 'MS',
      invoiceNumber: 'INV-OK-1',
      quantityLitres: 12000,
      requiresExceptionReview: false,
      status: 'submitted',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 3. Capacity exception routed explicitly with pending_exception_review + reason >= 5 chars -> ALLOWED; Supervisor CANNOT approve exception; Owner CAN approve!
  await assertSucceeds(
    setDoc(doc(supDb, 'tankerReceipts', 'rec_exception_1'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      tankId: 'tank_ms_1',
      productCode: 'MS',
      invoiceNumber: 'INV-EXC-1',
      quantityLitres: 18000,
      requiresExceptionReview: true,
      exceptionReason: 'Split compartment decanting verified by terminal slip',
      status: 'pending_exception_review',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertFails(
    updateDoc(doc(supDb, 'tankerReceipts', 'rec_exception_1'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(ownDb, 'tankerReceipts', 'rec_exception_1'), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // Turn 2 Hardening: Tanker receipt referencing a tank from another station -> DENIED!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'tanks', 'tank_other_station'), {
      id: 'tank_other_station',
      stationId: 'station-other',
      name: 'Other Station Tank',
      productCode: 'MS',
      capacityLitres: 50000,
      openingBookStock: 1000,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
  await assertFails(
    setDoc(doc(supDb, 'tankerReceipts', 'rec_cross_station_tank'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      tankId: 'tank_other_station',
      productCode: 'MS',
      invoiceNumber: 'INV-XST-1',
      quantityLitres: 5000,
      requiresExceptionReview: false,
      status: 'submitted',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
});

test('Firestore Rules (Defect 9): Credit Ledger disabled by default blocks reads/writes; when enabled rejects arbitrary status strings & requires idempotencyKey', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Credit Ledger disabled by default -> non-Super Admin read & write MUST FAIL!
  await assertFails(getDoc(doc(opDb, 'creditCustomers', 'cust_1')));
  await assertFails(
    setDoc(doc(opDb, 'creditLedger', 'cl_blocked_disabled'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_1',
      customerName: 'ABC Fleet Logistics',
      entryType: 'credit_sale',
      amount: 500,
      status: 'posted',
      idempotencyKey: 'idem_cl_blocked',
      createdBy: 'op_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Super Admin enables Credit Ledger -> validation rules apply
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, creditLedger: true, lubricants: false },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // Arbitrary status -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'creditLedger', 'cl_bad_status'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_1',
      customerName: 'ABC Fleet Logistics',
      entryType: 'credit_sale',
      amount: 500,
      status: 'approved_fake',
      idempotencyKey: 'idem_cl_1',
      createdBy: 'op_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Missing idempotencyKey -> DENIED!
  await assertFails(
    setDoc(doc(opDb, 'creditLedger', 'cl_no_idem'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_1',
      customerName: 'ABC Fleet Logistics',
      entryType: 'credit_sale',
      amount: 500,
      status: 'posted',
      createdBy: 'op_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Valid posted entry with idempotencyKey -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(opDb, 'creditLedger', 'cl_valid_1'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_1',
      customerName: 'ABC Fleet Logistics',
      entryType: 'credit_sale',
      amount: 500,
      status: 'posted',
      idempotencyKey: 'idem_cl_valid_1',
      createdBy: 'op_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );

  // Turn 2 Hardening: Credit ledger entry for missing, deactivated, or cross-station customer -> DENIED!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'creditCustomers', 'cust_inactive'), {
      customerId: 'cust_inactive',
      stationId: STATION_ID,
      displayName: 'Suspended Fleet',
      normalizedName: 'suspended fleet',
      isActive: false,
      ledgerVersion: 1,
      cachedOutstandingBalance: 0,
      createdAt: serverTimestamp(),
      createdBy: 'sa_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    });
    await setDoc(doc(db, 'creditCustomers', 'cust_other_station'), {
      customerId: 'cust_other_station',
      stationId: 'station-other',
      displayName: 'Remote Station Fleet',
      normalizedName: 'remote station fleet',
      isActive: true,
      ledgerVersion: 1,
      cachedOutstandingBalance: 0,
      createdAt: serverTimestamp(),
      createdBy: 'sa_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    });
  });

  for (const badCustId of ['cust_missing', 'cust_inactive', 'cust_other_station']) {
    await assertFails(
      setDoc(doc(opDb, 'creditLedger', `cl_bad_${badCustId}`), {
        stationId: STATION_ID,
        businessDate: TODAY_IST,
        customerId: badCustId,
        customerName: 'Invalid Target',
        entryType: 'credit_sale',
        amount: 500,
        status: 'posted',
        idempotencyKey: `idem_bad_${badCustId}`,
        createdBy: 'op_uid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        updatedBy: 'op_uid',
      })
    );
  }
});

test('Firestore Rules (Defect 10): Audit logs block client forgery of financial/security events & allow only whitelisted client_telemetry', async () => {
  const opDb = authedDb('op_uid', 'op@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Spoofing server_function OR client_fallback OR financial action 'approve_shift' -> DENIED!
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
  await assertFails(
    setDoc(doc(opDb, 'auditLogs', 'aud_forged_action'), {
      stationId: STATION_ID,
      action: 'approve_shift',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Forged financial action via telemetry',
      actorUid: 'op_uid',
      actorName: 'Shift Op',
      actorRole: 'shift_operator',
      auditSource: 'client_telemetry',
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(opDb, 'auditLogs', 'aud_forged_uid'), {
      stationId: STATION_ID,
      action: 'save_draft',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Impersonated Owner',
      actorUid: 'own_uid',
      actorName: 'Owner',
      actorRole: 'owner',
      auditSource: 'client_telemetry',
      createdAt: serverTimestamp(),
    })
  );

  // Legitimate whitelisted client_telemetry event with matching actorUid & actorRole -> ALLOWED!
  await assertSucceeds(
    setDoc(doc(opDb, 'auditLogs', 'aud_valid_telemetry'), {
      stationId: STATION_ID,
      action: 'save_draft',
      entityType: 'retailTransaction',
      entityId: 'rtx_submitted',
      summary: 'Operator saved draft shift',
      actorUid: 'op_uid',
      actorName: 'Shift Op',
      actorRole: 'shift_operator',
      auditSource: 'client_telemetry',
      createdAt: serverTimestamp(),
    })
  );

  // Audit logs remain strictly append-only (no update/delete even for Super Admin)
  await assertFails(updateDoc(doc(saDb, 'auditLogs', 'aud_1'), { summary: 'tampered' }));
  await assertFails(deleteDoc(doc(saDb, 'auditLogs', 'aud_1')));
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

  await assertFails(
    setDoc(doc(opDb, 'cashDenominations', `${STATION_ID}_${TODAY_IST}`), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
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

  await assertSucceeds(
    setDoc(doc(opDb, 'cashDenominations', `${STATION_ID}_${TODAY_IST}`), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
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
      active: false,
      createdAt: now,
      updatedAt: now,
    });
  });

  const otherDb = authedDb('other_station_uid', 'other@otherstation.in');
  await assertFails(getDoc(doc(otherDb, 'stationConfig', STATION_ID)));
  await assertFails(getDoc(doc(otherDb, 'retailTransactions', 'rtx_submitted')));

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
      businessDate: TODAY_IST,
      amount: 100,
      status: 'draft',
      createdBy: 'deactivated_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'deactivated_uid',
    })
  );
});

test('Firestore Rules (Defect 14): Disabled Lubricants blocks writes; 2T readings enforce deterministic ID == idempotencyKey; SoD blocks self-approval', async () => {
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Lubricants disabled by default -> write MUST FAIL!
  await assertFails(
    setDoc(doc(supDb, 'lubricantTransactions', 'lube_tx_blocked'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      productId: 'lube_1',
      quantity: 1,
      status: 'draft',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Super Admin enables Lubricants -> valid writes succeed!
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, lubricants: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // Defect 14: 2T meter reading with random docId != idempotencyKey -> DENIED!
  const deterministic2TKey = `2t_${STATION_ID}_${TODAY_IST}_machine1`;
  await assertFails(
    setDoc(doc(supDb, 'lubricant2TMeterReadings', 'random_doc_id_999'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      machineName: '2T Machine 1',
      openingMeter: 100,
      closingMeter: 105,
      salesLitres: 5,
      sellingRate: 120,
      salesAmount: 600,
      idempotencyKey: deterministic2TKey,
      status: 'submitted',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Deterministic docId == idempotencyKey -> ALLOWED on first create!
  await assertSucceeds(
    setDoc(doc(supDb, 'lubricant2TMeterReadings', deterministic2TKey), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      machineName: '2T Machine 1',
      openingMeter: 100,
      closingMeter: 105,
      salesLitres: 5,
      sellingRate: 120,
      salesAmount: 600,
      idempotencyKey: deterministic2TKey,
      status: 'submitted',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // Separation of Duties: Supervisor cannot self-approve own 2T reading; Owner CAN approve!
  await assertFails(
    updateDoc(doc(supDb, 'lubricant2TMeterReadings', deterministic2TKey), {
      status: 'approved',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(ownDb, 'lubricant2TMeterReadings', deterministic2TKey), {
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
      businessDate: TODAY_IST,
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

test('Real Emulator Concurrency (Defect 6): Simultaneous credit settlements serialize atomically & prevent over-settlement', async () => {
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Enable Credit Ledger for this station so settlement concurrency can run
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, creditLedger: true, lubricants: false },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // Helper replicating atomic transactional settlement with customer ledgerVersion & balance check
  const attemptAtomicSettlement = async (settlementId: string, amount: number) => {
    return runTransaction(supDb, async (tx) => {
      const custRef = doc(supDb, 'creditCustomers', 'cust_1');
      const settleRef = doc(supDb, 'creditLedger', settlementId);
      const [custSnap, existingSettle] = await Promise.all([tx.get(custRef), tx.get(settleRef)]);
      if (existingSettle.exists()) {
        throw new Error('DUPLICATE_SETTLEMENT');
      }
      const outstanding = Number(custSnap.data()?.cachedOutstandingBalance ?? 0);
      const version = Number(custSnap.data()?.ledgerVersion ?? 0);
      if (amount > outstanding) {
        throw new Error(`OVER_SETTLEMENT: requested ${amount} > outstanding ${outstanding}`);
      }
      tx.set(settleRef, {
        stationId: STATION_ID,
        businessDate: TODAY_IST,
        customerId: 'cust_1',
        customerName: 'ABC Fleet Logistics',
        entryType: 'credit_collection',
        amount,
        status: 'posted',
        idempotencyKey: settlementId,
        createdBy: 'sup_uid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        updatedBy: 'sup_uid',
      });
      tx.update(custRef, {
        cachedOutstandingBalance: outstanding - amount,
        ledgerVersion: version + 1,
        updatedAt: serverTimestamp(),
        updatedBy: 'sup_uid',
      });
      return outstanding - amount;
    });
  };

  // Launch TWO concurrent ₹800 settlements against ₹1,000 outstanding balance!
  const results = await Promise.allSettled([
    attemptAtomicSettlement('credit_settle_race_A', 800),
    attemptAtomicSettlement('credit_settle_race_B', 800),
  ]);

  const succeeded = results.filter((r) => r.status === 'fulfilled');
  const failed = results.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 1, 'Exactly ONE concurrent ₹800 settlement must succeed');
  assert.equal(failed.length, 1, 'The second concurrent ₹800 settlement must fail with OVER_SETTLEMENT');

  // Verify final persisted state in Emulator: outstanding === 200, ledgerVersion === 2
  const finalCust = await getDoc(doc(supDb, 'creditCustomers', 'cust_1'));
  assert.equal(finalCust.data()?.cachedOutstandingBalance, 200);
  assert.equal(finalCust.data()?.ledgerVersion, 2);

  // Verify idempotent retry on the winning settlement ID fails cleanly without creating duplicate
  const winningId = results[0].status === 'fulfilled' ? 'credit_settle_race_A' : 'credit_settle_race_B';
  await assert.rejects(() => attemptAtomicSettlement(winningId, 100), /DUPLICATE_SETTLEMENT/);
});

test('Super Admin & 6-Role Dashboard Query Matrix: All 11 affected collections + bootstrap consistency + deactivation + cross-station isolation', async () => {
  const OTHER_STATION = 'station-other';
  const NINE_STAFF_LIST_COLLECTIONS = [
    'staff',
    'tanks',
    'tankerReceipts',
    'tankDips',
    'stockAdjustments',
    'creditLedger',
    'lubricantTransactions',
    'lubricant2TMeterReadings',
    'pettyCashMovements',
  ] as const;
  const TEN_LIST_COLLECTIONS_INCLUDING_REPORT_CONFIG = [
    ...NINE_STAFF_LIST_COLLECTIONS,
    'reportConfigurations',
  ] as const;

  // Seed one document per collection in BOTH station-main and station-other (plus users for cross-station & deactivated)
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = serverTimestamp();

    const seedStationRecords = async (sid: string) => {
      await setDoc(doc(db, 'baselineReferences', `${sid}_baseline_2026-12-17`), {
        stationId: sid,
        importedBy: 'sa_uid',
        createdAt: now,
      });
      await setDoc(doc(db, 'staff', `${sid}_stf_1`), {
        staffId: `${sid}_stf_1`,
        stationId: sid,
        staffName: 'Ramesh',
        normalizedStaffName: 'ramesh',
        role: 'shift_operator',
        phone: '9876543210',
        staffCode: 'STF01',
        isActive: true,
        recordVersion: 1,
        createdAt: now,
        createdBy: 'sa_uid',
        updatedAt: now,
        updatedBy: 'sa_uid',
      });
      await setDoc(doc(db, 'tanks', `${sid}_tank_1`), {
        id: `${sid}_tank_1`,
        stationId: sid,
        name: 'HSD Tank 1',
        productCode: 'HSD',
        capacityLitres: 20000,
        openingBookStock: 8000,
        active: true,
        updatedAt: now,
        updatedBy: 'sa_uid',
      });
      await setDoc(doc(db, 'reportConfigurations', `${sid}_rep_1`), {
        reportId: 'daily_summary',
        stationId: sid,
        reportName: 'Daily Summary',
        category: 'executive',
        enabled: true,
        visible: true,
        allowedRoles: ['owner', 'admin', 'super_admin'],
        defaultExportFormat: 'pdf',
        availableExportFormats: ['pdf', 'excel'],
        requiredApprovalState: 'none',
        configVersion: 1,
        updatedAt: now,
        updatedBy: 'sa_uid',
      });
      await setDoc(doc(db, 'tankerReceipts', `${sid}_rec_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        tankId: `${sid}_tank_1`,
        quantityLitres: 5000,
        status: 'submitted',
        createdAt: now,
        createdBy: 'op_uid',
        updatedAt: now,
        updatedBy: 'op_uid',
      });
      await setDoc(doc(db, 'tankDips', `${sid}_dip_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        tankId: `${sid}_tank_1`,
        physicalDipLitres: 7900,
        status: 'submitted',
        createdAt: now,
        createdBy: 'op_uid',
        updatedAt: now,
        updatedBy: 'op_uid',
      });
      await setDoc(doc(db, 'stockAdjustments', `${sid}_adj_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        reason: 'Calibration check',
        createdAt: now,
        createdBy: 'own_uid',
        updatedAt: now,
        updatedBy: 'own_uid',
      });
      await setDoc(doc(db, 'creditLedger', `${sid}_cl_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        customerId: 'cust_1',
        amount: 500,
        entryType: 'credit_sale',
        status: 'posted',
        idempotencyKey: `${sid}_cl_1_idem`,
        createdAt: now,
        createdBy: 'op_uid',
        updatedAt: now,
        updatedBy: 'op_uid',
      });
      await setDoc(doc(db, 'lubricantTransactions', `${sid}_lt_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        quantity: 2,
        status: 'submitted',
        createdAt: now,
        createdBy: 'op_uid',
        updatedAt: now,
        updatedBy: 'op_uid',
      });
      await setDoc(doc(db, 'lubricant2TMeterReadings', `${sid}_l2t_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        openingMeter: 100,
        closingMeter: 110,
        idempotencyKey: `${sid}_l2t_1`,
        status: 'submitted',
        createdAt: now,
        createdBy: 'op_uid',
        updatedAt: now,
        updatedBy: 'op_uid',
      });
      await setDoc(doc(db, 'pettyCashMovements', `${sid}_pcm_1`), {
        stationId: sid,
        businessDate: TODAY_IST,
        amount: 1000,
        movementType: 'opening_float',
        status: 'submitted',
        createdAt: now,
        createdBy: 'op_uid',
        updatedAt: now,
        updatedBy: 'op_uid',
      });
    };

    await seedStationRecords(STATION_ID);
    await seedStationRecords(OTHER_STATION);

    // Enable optional modules on station-main & station-other for the full 11-collection matrix test
    await setDoc(doc(db, 'stationConfig', STATION_ID), {
      stationId: STATION_ID,
      modules: { dashboard: true, retail: true, creditLedger: true, lubricants: true },
      currency: 'INR',
      currencySymbol: '₹',
      dateFormat: 'DD-MM-YYYY',
      timeZone: 'Asia/Kolkata',
      allowFutureDates: false,
      updatedAt: now,
      updatedBy: 'sa_uid',
    });
    await setDoc(doc(db, 'stationConfig', OTHER_STATION), {
      stationId: OTHER_STATION,
      modules: { dashboard: true, retail: true, creditLedger: true, lubricants: true },
      currency: 'INR',
      currencySymbol: '₹',
      dateFormat: 'DD-MM-YYYY',
      timeZone: 'Asia/Kolkata',
      allowFutureDates: false,
      updatedAt: now,
      updatedBy: 'other_sa_uid',
    });

    // Other-station Super Admin
    await setDoc(doc(db, 'users', 'other_sa_uid'), {
      uid: 'other_sa_uid',
      stationId: OTHER_STATION,
      displayName: 'Other Station Super Admin',
      email: 'other-sa@otherpump.in',
      role: 'super_admin',
      active: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  // Actual Dashboard query shapes used by fetchMasterData & fetchStationOperationalData
  const runStaffListQuery = (db: ReturnType<typeof authedDb>, colName: string, sid: string) =>
    getDocs(
      query(
        collection(db, colName),
        where('stationId', '==', sid),
        orderBy(documentId()),
        limit(500)
      )
    );

  const runStaffSimpleListQuery = (db: ReturnType<typeof authedDb>, colName: string, sid: string) =>
    getDocs(query(collection(db, colName), where('stationId', '==', sid), limit(200)));

  const runBaselineGet = (db: ReturnType<typeof authedDb>, sid: string) =>
    getDoc(doc(db, 'baselineReferences', `${sid}_baseline_2026-12-17`));

  // 1a. Verified Bootstrap Super Admin (kumar.selva.c@gmail.com) — BEFORE /users/{uid} exists (initial bootstrap)
  const bootFreshDb = authedDb('boot_uid_fresh', 'kumar.selva.c@gmail.com', true);
  // Also test mixed-case email normalization in rules (e.g. Kumar.Selva.C@gmail.com)
  const bootMixedCaseDb = authedDb('boot_uid_mixed', 'Kumar.Selva.C@Gmail.com', true);
  // 1b. Standard Super Admin (sa_uid)
  const saDb = authedDb('sa_uid', 'sa@durai.in', true);
  // 2. Admin
  const admDb = authedDb('adm_uid', 'admin@durai.in', true);
  // 3. Owner
  const ownDb = authedDb('own_uid', 'owner@durai.in', true);
  // 4. Supervisor / Manager
  const supDb = authedDb('sup_uid', 'sup@durai.in', true);
  // 5. Shift Operator
  const opDb = authedDb('op_uid', 'op@durai.in', true);
  // 6. Unauthorized actors: unauthenticated, unverified bootstrap, unprovisioned stranger
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const unverifiedBootDb = authedDb('boot_unverified', 'kumar.selva.c@gmail.com', false);
  const strangerDb = authedDb('stranger_uid', 'stranger@external.com', true);
  // Cross-station actor
  const otherStationSaDb = authedDb('other_sa_uid', 'other-sa@otherpump.in', true);

  // Verify bootstrap Super Admin can provision own /users/{uid} doc and then read all 11 collections
  await assertSucceeds(
    setDoc(doc(bootFreshDb, 'users', 'boot_uid_fresh'), {
      uid: 'boot_uid_fresh',
      stationId: STATION_ID,
      displayName: 'Selva Kumar',
      email: 'kumar.selva.c@gmail.com',
      role: 'super_admin',
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Super Admin roles (Bootstrap Super Admin, Mixed-case Bootstrap, Standard Super Admin)
  // MUST succeed on ALL 11 affected collections (including reportConfigurations) for station-main and FAIL on station-other
  const superAdminActors = [
    ['bootstrap Super Admin (provisioned)', bootFreshDb],
    ['bootstrap Super Admin (mixed-case, unprovisioned)', bootMixedCaseDb],
    ['standard Super Admin', saDb],
  ] as const;

  for (const [label, db] of superAdminActors) {
    const baseSnap = await assertSucceeds(runBaselineGet(db, STATION_ID));
    assert.equal(baseSnap.exists(), true, `${label} must read baselineReferences`);
    await assertFails(runBaselineGet(db, OTHER_STATION));
    await assertSucceeds(runStaffSimpleListQuery(db, 'staff', STATION_ID));
    for (const colName of TEN_LIST_COLLECTIONS_INCLUDING_REPORT_CONFIG) {
      const snap = await assertSucceeds(runStaffListQuery(db, colName, STATION_ID));
      assert.ok(snap.docs.length >= 1, `${label} must read ${colName} in ${STATION_ID}`);
      // Cross-station query MUST be DENIED!
      await assertFails(runStaffListQuery(db, colName, OTHER_STATION));
    }
  }

  // Admin & Owner MUST succeed on baselineReferences + 9 staff collections for station-main,
  // MUST be DENIED on reportConfigurations (STRICTLY Super Admin ONLY!), and MUST be DENIED on station-other
  const adminAndOwnerActors = [
    ['Admin', admDb],
    ['Owner', ownDb],
  ] as const;

  for (const [label, db] of adminAndOwnerActors) {
    const baseSnap = await assertSucceeds(runBaselineGet(db, STATION_ID));
    assert.equal(baseSnap.exists(), true, `${label} must read baselineReferences`);
    await assertFails(runBaselineGet(db, OTHER_STATION));
    await assertFails(runStaffListQuery(db, 'reportConfigurations', STATION_ID));
    await assertFails(getDoc(doc(db, 'reportConfigurations', `${STATION_ID}_rep_1`)));
    await assertSucceeds(runStaffSimpleListQuery(db, 'staff', STATION_ID));
    for (const colName of NINE_STAFF_LIST_COLLECTIONS) {
      const snap = await assertSucceeds(runStaffListQuery(db, colName, STATION_ID));
      assert.ok(snap.docs.length >= 1, `${label} must read ${colName} in ${STATION_ID}`);
      await assertFails(runStaffListQuery(db, colName, OTHER_STATION));
    }
  }

  // Supervisor/Manager and Shift Operator MUST succeed on the 9 staff collections for station-main,
  // MUST be DENIED on baselineReferences (Owner+ only) AND reportConfigurations (Super Admin only),
  // and MUST be DENIED on station-other
  const nonOwnerStaffActors = [
    ['Supervisor/Manager', supDb],
    ['Shift Operator', opDb],
  ] as const;

  for (const [label, db] of nonOwnerStaffActors) {
    await assertFails(runBaselineGet(db, STATION_ID));
    await assertFails(runBaselineGet(db, OTHER_STATION));
    await assertFails(runStaffListQuery(db, 'reportConfigurations', STATION_ID));
    await assertFails(getDoc(doc(db, 'reportConfigurations', `${STATION_ID}_rep_1`)));
    await assertSucceeds(runStaffSimpleListQuery(db, 'staff', STATION_ID));
    for (const colName of NINE_STAFF_LIST_COLLECTIONS) {
      const snap = await assertSucceeds(runStaffListQuery(db, colName, STATION_ID));
      assert.ok(snap.docs.length >= 1, `${label} must read ${colName} in ${STATION_ID}`);
      await assertFails(runStaffListQuery(db, colName, OTHER_STATION));
    }
  }

  // Unauthorized users (unauthenticated, unverified bootstrap email, unprovisioned verified stranger)
  // MUST be DENIED on ALL 11 collections!
  const unauthorizedActors = [
    ['unauthenticated', unauthDb],
    ['unverified bootstrap email', unverifiedBootDb],
    ['unprovisioned verified user', strangerDb],
  ] as const;

  for (const [, db] of unauthorizedActors) {
    await assertFails(runBaselineGet(db, STATION_ID));
    await assertFails(runStaffSimpleListQuery(db, 'staff', STATION_ID));
    for (const colName of TEN_LIST_COLLECTIONS_INCLUDING_REPORT_CONFIG) {
      await assertFails(runStaffListQuery(db, colName, STATION_ID));
    }
  }

  // Cross-station Super Admin (station-other) MUST succeed on station-other and be DENIED on ALL 11 collections of station-main!
  await assertSucceeds(runBaselineGet(otherStationSaDb, OTHER_STATION));
  await assertFails(runBaselineGet(otherStationSaDb, STATION_ID));
  for (const colName of TEN_LIST_COLLECTIONS_INCLUDING_REPORT_CONFIG) {
    await assertSucceeds(runStaffListQuery(otherStationSaDb, colName, OTHER_STATION));
    await assertFails(runStaffListQuery(otherStationSaDb, colName, STATION_ID));
  }

  // Bootstrap Super Admin assigned to custom stationId in /users/{uid} MUST read their assigned station and NOT station-main
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = serverTimestamp();
    await setDoc(doc(db, 'users', 'boot_custom_station'), {
      uid: 'boot_custom_station',
      stationId: OTHER_STATION,
      displayName: 'Selva Custom Station',
      email: 'kumar.selva.c@gmail.com',
      role: 'super_admin',
      active: true,
      createdAt: now,
      updatedAt: now,
    });
  });
  const bootCustomStationDb = authedDb('boot_custom_station', 'kumar.selva.c@gmail.com', true);
  await assertSucceeds(runBaselineGet(bootCustomStationDb, OTHER_STATION));
  await assertSucceeds(runStaffListQuery(bootCustomStationDb, 'tanks', OTHER_STATION));
  await assertSucceeds(runStaffListQuery(bootCustomStationDb, 'reportConfigurations', OTHER_STATION));
  await assertFails(runBaselineGet(bootCustomStationDb, STATION_ID));
  await assertFails(runStaffListQuery(bootCustomStationDb, 'tanks', STATION_ID));
  await assertFails(runStaffListQuery(bootCustomStationDb, 'reportConfigurations', STATION_ID));

  // SECURITY INVARIANT: Deactivating the bootstrap Super Admin account (active: false) MUST revoke ALL 11 collections!
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await updateDoc(doc(db, 'users', 'boot_uid_fresh'), { active: false });
  });
  await assertFails(runBaselineGet(bootFreshDb, STATION_ID));
  await assertFails(runStaffSimpleListQuery(bootFreshDb, 'staff', STATION_ID));
  for (const colName of TEN_LIST_COLLECTIONS_INCLUDING_REPORT_CONFIG) {
    await assertFails(runStaffListQuery(bootFreshDb, colName, STATION_ID));
  }
  // Deactivated user can still read their own /users/{uid} doc so the UI can show Account Deactivated,
  // but CANNOT update their own profile.
  await assertSucceeds(getDoc(doc(bootFreshDb, 'users', 'boot_uid_fresh')));
  await assertFails(
    updateDoc(doc(bootFreshDb, 'users', 'boot_uid_fresh'), {
      displayName: 'Hacked',
      updatedAt: serverTimestamp(),
    })
  );
});

test('Firestore Rules (Module Access Enforcement): Disabled Lubricants & Credit Ledger deny non-Super Admin reads/writes, allow Super Admin inspection, and preserve historical data on re-enable', async () => {
  const admDb = authedDb('adm_uid', 'admin@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const opDb = authedDb('op_uid', 'op@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // Seed historical lubricant & credit records while both modules are disabled (default state)
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = serverTimestamp();
    await setDoc(doc(db, 'lubricantProducts', 'lube_hist_1'), {
      id: 'lube_hist_1',
      stationId: STATION_ID,
      name: 'Servo 4T Historical',
      active: true,
      updatedAt: now,
    });
    await setDoc(doc(db, 'lubricantTransactions', 'lt_hist_1'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      productId: 'lube_hist_1',
      quantity: 3,
      status: 'approved',
      createdBy: 'op_uid',
      createdAt: now,
      updatedAt: now,
      updatedBy: 'sup_uid',
    });
    await setDoc(doc(db, 'lubricant2TMeterReadings', `2t_${STATION_ID}_${TODAY_IST}_hist`), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      openingMeter: 50,
      closingMeter: 55,
      idempotencyKey: `2t_${STATION_ID}_${TODAY_IST}_hist`,
      status: 'approved',
      createdBy: 'op_uid',
      createdAt: now,
      updatedAt: now,
      updatedBy: 'sup_uid',
    });
    await setDoc(doc(db, 'creditLedger', 'cl_hist_1'), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      customerId: 'cust_1',
      customerName: 'ABC Fleet Logistics',
      entryType: 'credit_sale',
      amount: 1000,
      status: 'posted',
      idempotencyKey: 'hist_cl_1',
      createdBy: 'op_uid',
      createdAt: now,
      updatedAt: now,
      updatedBy: 'op_uid',
    });
    await setDoc(doc(db, 'stationConfig', STATION_ID), {
      stationId: STATION_ID,
      modules: { dashboard: true, retail: true, creditLedger: false, lubricants: false },
      currency: 'INR',
      currencySymbol: '₹',
      dateFormat: 'DD-MM-YYYY',
      timeZone: 'Asia/Kolkata',
      allowFutureDates: false,
      updatedAt: now,
      updatedBy: 'sa_uid',
    });
  });

  // All non-Super Admin roles MUST be denied reads (get & list) AND writes on disabled Lubricants & Credit Ledger
  for (const db of [admDb, ownDb, supDb, opDb]) {
    await assertFails(getDoc(doc(db, 'lubricantProducts', 'lube_hist_1')));
    await assertFails(getDocs(query(collection(db, 'lubricantProducts'), where('stationId', '==', STATION_ID))));
    await assertFails(getDoc(doc(db, 'lubricantTransactions', 'lt_hist_1')));
    await assertFails(getDocs(query(collection(db, 'lubricantTransactions'), where('stationId', '==', STATION_ID))));
    await assertFails(getDoc(doc(db, 'lubricant2TMeterReadings', `2t_${STATION_ID}_${TODAY_IST}_hist`)));
    await assertFails(getDocs(query(collection(db, 'lubricant2TMeterReadings'), where('stationId', '==', STATION_ID))));
    await assertFails(getDoc(doc(db, 'creditCustomers', 'cust_1')));
    await assertFails(getDocs(query(collection(db, 'creditCustomers'), where('stationId', '==', STATION_ID))));
    await assertFails(getDoc(doc(db, 'creditLedger', 'cl_hist_1')));
    await assertFails(getDocs(query(collection(db, 'creditLedger'), where('stationId', '==', STATION_ID))));
  }

  // Super Admin CAN still inspect historical records & config while disabled
  assert.equal((await assertSucceeds(getDoc(doc(saDb, 'lubricantProducts', 'lube_hist_1')))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(saDb, 'lubricantTransactions', 'lt_hist_1')))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(saDb, 'creditCustomers', 'cust_1')))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(saDb, 'creditLedger', 'cl_hist_1')))).exists(), true);

  // Re-enabling both modules immediately restores Admin/Staff access with all historical records intact
  await assertSucceeds(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, retail: true, creditLedger: true, lubricants: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );
  assert.equal((await assertSucceeds(getDoc(doc(admDb, 'lubricantProducts', 'lube_hist_1')))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(admDb, 'lubricantTransactions', 'lt_hist_1')))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(admDb, 'creditCustomers', 'cust_1')))).exists(), true);
  assert.equal((await assertSucceeds(getDoc(doc(opDb, 'creditLedger', 'cl_hist_1')))).exists(), true);
});

test('Firestore Rules (H. Modules Security Rules Atomic Tx): enforces strict boolean schema, idempotency, audit log, and Super Admin-only access when Cloud Functions are undeployed', async () => {
  const { saveStationModulesViaSecurityRulesTx } = await import('../services/firestoreService');
  const saDb = authedDb('sa_uid', 'sa@durai.in');
  const admDb = authedDb('adm_uid', 'admin@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');

  // 1. Unknown module key or non-boolean flag MUST be rejected by isValidModulesMap even for Super Admin!
  await assertFails(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, unknownHackKey: true },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );
  await assertFails(
    updateDoc(doc(saDb, 'stationConfig', STATION_ID), {
      modules: { dashboard: true, creditLedger: 'yes' },
      updatedAt: serverTimestamp(),
      updatedBy: 'sa_uid',
    })
  );

  // 2. Super Admin enabling tankStock + creditLedger via atomic Firestore Security Rules tx -> SUCCEEDS!
  const res1 = await assertSucceeds(
    saveStationModulesViaSecurityRulesTx({
      stationId: STATION_ID,
      modules: { tankStock: true, creditLedger: true },
      actorUid: 'sa_uid',
      actorName: 'Super Admin',
      reason: 'Enable Fuel Stock & Credit Ledger',
      idempotencyKey: 'rules_tx_key_1',
      firestoreDb: saDb as unknown as Parameters<typeof saveStationModulesViaSecurityRulesTx>[0]['firestoreDb'],
    })
  );
  assert.equal(res1.ok, true);
  assert.equal(res1.unchanged, false);
  assert.equal(res1.modules.tankStock, true);
  assert.equal(res1.modules.creditLedger, true);
  assert.equal(res1.modules.lubricants, false, 'Unrelated lubricants flag must remain false');
  assert.equal(res1.modules.dashboard, true, 'Unrelated dashboard flag must remain true');
  assert.equal(res1.configVersion, 1);

  // 3. Idempotent retry with same key OR unchanged flags -> succeeds with unchanged=true & NO version bump!
  const resRetry = await assertSucceeds(
    saveStationModulesViaSecurityRulesTx({
      stationId: STATION_ID,
      modules: { tankStock: true, creditLedger: true },
      actorUid: 'sa_uid',
      actorName: 'Super Admin',
      idempotencyKey: 'rules_tx_key_1',
      firestoreDb: saDb as unknown as Parameters<typeof saveStationModulesViaSecurityRulesTx>[0]['firestoreDb'],
    })
  );
  assert.equal(resRetry.unchanged, true);
  assert.equal(resRetry.configVersion, res1.configVersion);

  // 4. Verify audit log written atomically & Admin/Owner attempts via the exact same tx MUST BE DENIED by Firestore Rules!
  const auditsSnap = await assertSucceeds(
    getDocs(query(collection(saDb, 'auditLogs'), where('stationId', '==', STATION_ID)))
  );
  const modAudits = auditsSnap.docs.filter((d) => d.data().operation === 'update_station_modules');
  assert.equal(modAudits.length, 1, 'Exactly one atomic audit log entry must be written for the real change');

  await assertFails(
    saveStationModulesViaSecurityRulesTx({
      stationId: STATION_ID,
      modules: { lubricants: true },
      actorUid: 'adm_uid',
      actorName: 'Admin',
      idempotencyKey: 'adm_attempt_1',
      firestoreDb: admDb as unknown as Parameters<typeof saveStationModulesViaSecurityRulesTx>[0]['firestoreDb'],
    })
  );
  await assertFails(
    saveStationModulesViaSecurityRulesTx({
      stationId: STATION_ID,
      modules: { lubricants: true },
      actorUid: 'own_uid',
      actorName: 'Owner',
      idempotencyKey: 'own_attempt_1',
      firestoreDb: ownDb as unknown as Parameters<typeof saveStationModulesViaSecurityRulesTx>[0]['firestoreDb'],
    })
  );
});

test('Firestore Rules (Option A & Cloud Functions Switch): Super Admin-only toggle and secure Option A dailyClosings lifecycle', async () => {
  const { saveCloudFunctionsSetting } = await import('../services/firestoreService');
  const opDb = authedDb('op_uid', 'op@durai.in');
  const supDb = authedDb('sup_uid', 'sup@durai.in');
  const ownDb = authedDb('own_uid', 'owner@durai.in');
  const admDb = authedDb('adm_uid', 'admin@durai.in');
  const saDb = authedDb('sa_uid', 'sa@durai.in');

  // 1. Admin & Owner CANNOT toggle cloudFunctionsEnabled on stationConfig
  await assertFails(
    updateDoc(doc(admDb, 'stationConfig', STATION_ID), {
      cloudFunctionsEnabled: false,
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );
  await assertFails(
    updateDoc(doc(ownDb, 'stationConfig', STATION_ID), {
      cloudFunctionsEnabled: false,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 2. Super Admin CAN switch Cloud Functions OFF (Option A) via atomic tx + audit log
  await assertSucceeds(
    saveCloudFunctionsSetting({
      stationId: STATION_ID,
      enabled: false,
      actorUid: 'sa_uid',
      actorName: 'Super Admin',
      actorRole: 'super_admin',
      reason: 'Activate Option A (Firestore Security Rules mode)',
      firestoreDb: saDb as unknown as Parameters<typeof saveCloudFunctionsSetting>[0]['firestoreDb'],
    })
  );

  const cfgSnap = await assertSucceeds(getDoc(doc(saDb, 'stationConfig', STATION_ID)));
  assert.equal(cfgSnap.data()?.cloudFunctionsEnabled, false);

  // 3. In Option A (cloudFunctionsEnabled == false), dailyClosings enforces RBAC + separation of duties + anti-forgery
  const closingDocId = `${STATION_ID}_${TODAY_IST}`;
  await assertSucceeds(
    setDoc(doc(supDb, 'dailyClosings', closingDocId), {
      stationId: STATION_ID,
      businessDate: TODAY_IST,
      status: 'open',
      createdBy: 'sup_uid',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'submitted',
      submittedBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );

  // 3a. Shift Operator CANNOT close; Supervisor CANNOT self-close; forging computedByServer == true is STILL DENIED!
  await assertFails(
    updateDoc(doc(opDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'op_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'op_uid',
    })
  );
  await assertFails(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'own_uid',
      computedByServer: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 3b. Owner (different from submittedBy sup_uid) CAN close cleanly in Option A
  await assertSucceeds(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'own_uid',
      locked: true,
      expectedCash: 50000,
      actualCash: 50000,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 3c. Owner CANNOT self-verify (closedBy == own_uid); Admin (different uid) CAN verify with verifiedSnapshot!
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'verified',
      verifiedBy: 'own_uid',
      verifiedSnapshot: { expectedCash: 50000, actualCash: 50000, cashDifference: 0 },
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(admDb, 'dailyClosings', closingDocId), {
      status: 'verified',
      verifiedBy: 'adm_uid',
      verifiedSnapshot: { expectedCash: 50000, actualCash: 50000, cashDifference: 0 },
      updatedAt: serverTimestamp(),
      updatedBy: 'adm_uid',
    })
  );

  // 3d. Reopen requires Owner+ with reopenApproved == true, reason >= 5 chars, and growing reopenHistory
  await assertFails(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'open',
      locked: false,
      reopenApproved: true,
      reopenReason: 'Supervisor should not reopen',
      reopenHistory: [{ reopenedAt: '2026-12-23T00:00:00Z', reopenedBy: 'sup_uid', reason: 'Supervisor should not reopen' }],
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertSucceeds(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'open',
      locked: false,
      reopenApproved: true,
      reopenReason: 'Correct missed tanker receipt entry',
      reopenHistory: [
        {
          reopenedAt: '2026-12-23T10:00:00Z',
          reopenedBy: 'own_uid',
          reopenedByName: 'Owner',
          reason: 'Correct missed tanker receipt entry',
        },
      ],
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );

  // 4. Super Admin switches Cloud Functions back ON -> direct client close on dailyClosings is DENIED again!
  await assertSucceeds(
    saveCloudFunctionsSetting({
      stationId: STATION_ID,
      enabled: true,
      actorUid: 'sa_uid',
      actorName: 'Super Admin',
      actorRole: 'super_admin',
      reason: 'Re-enable Cloud Functions mode',
      firestoreDb: saDb as unknown as Parameters<typeof saveCloudFunctionsSetting>[0]['firestoreDb'],
    })
  );
  await assertSucceeds(
    updateDoc(doc(supDb, 'dailyClosings', closingDocId), {
      status: 'submitted',
      submittedBy: 'sup_uid',
      updatedAt: serverTimestamp(),
      updatedBy: 'sup_uid',
    })
  );
  await assertFails(
    updateDoc(doc(ownDb, 'dailyClosings', closingDocId), {
      status: 'closed',
      closedBy: 'own_uid',
      locked: true,
      updatedAt: serverTimestamp(),
      updatedBy: 'own_uid',
    })
  );
});




