#!/bin/sh
set -eu

APP_URL="${E2E_APP_URL:-http://localhost:3000/?emulators=1}"
FS_RAW="${FIRESTORE_EMULATOR_HOST:-}"
AUTH_RAW="${FIREBASE_AUTH_EMULATOR_HOST:-}"

# FAIL-CLOSED EMULATOR SAFETY GUARD:
# Refuse to run or issue any DELETE/seed requests unless explicitly bound to local emulators.
case "$FS_RAW" in
  127.0.0.1:*|localhost:*) ;;
  *)
    echo "SAFETY ABORT: FIRESTORE_EMULATOR_HOST must be localhost/127.0.0.1 (got: '${FS_RAW}'). Refusing to risk live Firestore!"
    exit 1
    ;;
esac

case "$AUTH_RAW" in
  127.0.0.1:*|localhost:*) ;;
  *)
    echo "SAFETY ABORT: FIREBASE_AUTH_EMULATOR_HOST must be localhost/127.0.0.1 (got: '${AUTH_RAW}'). Refusing to risk live Auth!"
    exit 1
    ;;
esac

case "$APP_URL" in
  http://localhost:3000/*emulators=1*|http://127.0.0.1:3000/*emulators=1*) ;;
  *)
    echo "SAFETY ABORT: E2E_APP_URL must target localhost/127.0.0.1 with ?emulators=1 (got: '${APP_URL}')."
    exit 1
    ;;
esac

FS_HOST="http://${FS_RAW}"
AUTH_HOST="http://${AUTH_RAW}"

cleanup() {
  playwright-cli close >/dev/null 2>&1 || true
  rm -rf .playwright-cli >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== 1. Seeding Isolated Local Auth + Named Firestore DB Emulator (ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c) ==="
FS_HOST="$FS_HOST" AUTH_HOST="$AUTH_HOST" node - << 'NODE_SEED'
const PROJECT_ID = 'master-woodland-ww2pc';
const DATABASE_ID = 'ai-studio-bc8d5f10-7960-433e-938f-831ab68ff49c';
const STATION_ID = 'station-main';
const OTHER_STATION_ID = 'station-other';
const AUTH_HOST = process.env.AUTH_HOST || '';
const FS_HOST = process.env.FS_HOST || '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(FS_HOST) || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(AUTH_HOST)) {
  throw new Error('SAFETY ABORT: Refusing to seed/clear non-localhost emulator endpoints.');
}
const PASSWORD = 'FuelVision#Test2026!';
const TODAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());

function toFsVal(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsVal) } };
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) if (v !== undefined) fields[k] = toFsVal(v);
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

async function setDoc(col, id, data) {
  const fields = {};
  for (const [k, v] of Object.entries(data)) if (v !== undefined) fields[k] = toFsVal(v);
  const r = await fetch(`${FS_HOST}/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents/${col}/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ fields }),
  });
  if (!r.ok) throw new Error(`setDoc ${col}/${id}: ${r.status} ${await r.text()}`);
}

async function createUser(u) {
  const r = await fetch(`${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({
      localId: u.uid,
      email: u.email,
      password: PASSWORD,
      displayName: u.displayName,
      emailVerified: true,
    }),
  });
  if (!r.ok) throw new Error(`createUser ${u.uid}: ${r.status} ${await r.text()}`);
  await setDoc('users', u.uid, {
    uid: u.uid,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    stationId: u.stationId || STATION_ID,
    active: u.active,
  });
}

(async () => {
  await fetch(`${FS_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`, { method: 'DELETE' });
  await fetch(`${AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });

  const users = [
    { uid: 'boot_sa_uid', email: 'kumar.selva.c@gmail.com', displayName: 'Selva Kumar', role: 'super_admin', active: true },
    { uid: 'adm_uid', email: 'admin@durai.in', displayName: 'Station Admin', role: 'admin', active: true },
    { uid: 'own_uid', email: 'owner@durai.in', displayName: 'Station Owner', role: 'owner', active: true },
    { uid: 'sup_uid', email: 'sup@durai.in', displayName: 'Shift Supervisor', role: 'supervisor_manager', active: true },
    { uid: 'op_uid', email: 'op@durai.in', displayName: 'Shift Operator', role: 'shift_operator', active: true },
    { uid: 'deact_uid', email: 'deactivated@durai.in', displayName: 'Deactivated Staff', role: 'shift_operator', active: false },
  ];
  for (const u of users) await createUser(u);

  // Main station (station-main)
  await setDoc('stations', STATION_ID, {
    stationId: STATION_ID, name: 'DURAI ENERGY FUELS', code: 'DEF-01', city: 'Chennai', state: 'Tamil Nadu', active: true,
  });
  await setDoc('stationConfig', STATION_ID, {
    stationId: STATION_ID,
    modules: {
      dashboard: true, retail: true, tankStock: true, collections: true, creditLedger: true,
      expenses: true, cashDenominations: true, dailySummary: true,
      reports: true, lubricants: true,
    },
    currency: 'INR', currencySymbol: '₹', dateFormat: 'DD-MM-YYYY', timeZone: 'Asia/Kolkata',
    allowFutureDates: false, pettyCashFloatAmount: 5000, configVersion: 1,
  });
  await setDoc('fuelProducts', 'prod_ms', { id: 'prod_ms', stationId: STATION_ID, code: 'MS', name: 'Petrol (MS)', unit: 'L', currentRate: 102.63, active: true });
  await setDoc('fuelProducts', 'prod_hsd', { id: 'prod_hsd', stationId: STATION_ID, code: 'HSD', name: 'Diesel (HSD)', unit: 'L', currentRate: 94.24, active: true });
  await setDoc('dispensers', 'disp_1', { id: 'disp_1', stationId: STATION_ID, code: 'D1', name: 'Dispenser 1', active: true });
  await setDoc('tanks', 'tank_ms_1', { id: 'tank_ms_1', stationId: STATION_ID, tankCode: 'T1', name: 'MS Tank 1', productId: 'prod_ms', productCode: 'MS', capacityLitres: 20000, openingBookStock: 10000, active: true });
  await setDoc('nozzles', 'noz_p1', { id: 'noz_p1', stationId: STATION_ID, dispenserId: 'disp_1', dispenserName: 'Dispenser 1', nozzleNumber: 'P1', name: 'Pump 1 MS', productId: 'prod_ms', productCode: 'MS', tankId: 'tank_ms_1', active: true });
  await setDoc('shifts', 'shift_m', { id: 'shift_m', stationId: STATION_ID, name: 'Morning Shift', code: 'M1', startTime: '06:00', endTime: '14:00', active: true });
  await setDoc('staff', 'stf_1', { staffId: 'stf_1', stationId: STATION_ID, staffName: 'Ramesh K', normalizedStaffName: 'ramesh k', role: 'shift_operator', staffCode: 'DEF-01', phone: '9840011223', isActive: true, recordVersion: 1 });
  await setDoc('paymentModes', 'pm_cash', { id: 'pm_cash', stationId: STATION_ID, name: 'Cash', modeCategory: 'cash', active: true });
  await setDoc('paymentModes', 'pm_upi', { id: 'pm_upi', stationId: STATION_ID, name: 'PhonePe UPI', modeCategory: 'digital', paymentChannel: 'upi', active: true });
  await setDoc('expenseCategories', 'ec_maint', { id: 'ec_maint', stationId: STATION_ID, name: 'Station Maintenance', active: true });
  await setDoc('lubricantProducts', 'lube_1', { id: 'lube_1', stationId: STATION_ID, skuCode: 'SERVO-4T', name: 'Servo 4T 1L', packSize: '1L', unitPrice: 400, mrp: 400, openingStock: 20, currentStock: 18, active: true });
  await setDoc('creditCustomers', 'cust_1', { customerId: 'cust_1', stationId: STATION_ID, displayName: 'ABC Fleet Logistics', normalizedName: 'abc fleet logistics', isActive: true, ledgerVersion: 1, cachedOutstandingBalance: 10000 });
  await setDoc('fuelRateHistory', 'rate_ms_1', { id: 'rate_ms_1', stationId: STATION_ID, productId: 'prod_ms', productCode: 'MS', rate: 102.63, effectiveDate: '2026-01-01' });
  await setDoc('baselineReferences', `${STATION_ID}_baseline_2026-12-17`, { stationId: STATION_ID, importedBy: 'boot_sa_uid', businessDate: '2026-12-17', expectedCash: 65393.55, actualCash: 65253.12 });
  await setDoc('reportConfigurations', `${STATION_ID}_daily_sales`, { reportId: 'daily_sales', stationId: STATION_ID, reportName: '1. Daily Sales Report', category: 'Sales', enabled: true, visible: true, allowedRoles: ['super_admin', 'admin', 'owner', 'supervisor_manager'], defaultExportFormat: 'excel', availableExportFormats: ['excel', 'pdf', 'csv', 'print'], requiredApprovalState: 'none', configVersion: 1 });
  await setDoc('retailTransactions', 'rtx_e2e_1', { stationId: STATION_ID, businessDate: TODAY, shiftId: 'shift_m', shiftName: 'Morning Shift', operatorName: 'Shift Operator', status: 'approved', locked: true, totalMsLitres: 500, totalMsAmount: 51315, totalHsdLitres: 0, totalHsdAmount: 0, totalLitres: 500, totalAmount: 51315, readingCount: 1, recordVersion: 2, createdBy: 'op_uid', approvedBy: 'sup_uid' });
  await setDoc('retailNozzleReadings', 'rnr_e2e_1', { transactionId: 'rtx_e2e_1', stationId: STATION_ID, businessDate: TODAY, dispenserId: 'disp_1', dispenserName: 'Dispenser 1', nozzleId: 'noz_p1', nozzleNumber: 'P1', productId: 'prod_ms', productCode: 'MS', openingReading: 1000, closingReading: 1505, testingQty: 5, grossDispensedLitres: 505, netLitres: 500, sellingRate: 102.63, salesAmount: 51315, status: 'approved', locked: true, recordVersion: 2, createdBy: 'op_uid' });
  await setDoc('collections', 'col_e2e_upi', { stationId: STATION_ID, businessDate: TODAY, paymentModeId: 'pm_upi', paymentModeName: 'PhonePe UPI', modeCategory: 'digital', paymentChannel: 'upi', amount: 20000, settlementStatus: 'pending', status: 'active', recordVersion: 1, createdBy: 'op_uid' });
  await setDoc('creditLedger', 'cl_e2e_1', { stationId: STATION_ID, businessDate: TODAY, customerId: 'cust_1', customerName: 'ABC Fleet Logistics', entryType: 'credit_sale', amount: 10000, status: 'posted', idempotencyKey: 'e2e_cl_1', recordVersion: 1, createdBy: 'op_uid' });
  await setDoc('expenses', 'exp_e2e_1', { stationId: STATION_ID, businessDate: TODAY, categoryId: 'ec_maint', categoryName: 'Station Maintenance', custodySource: 'cash_drawer', modeCategory: 'cash', amount: 1315, status: 'approved', locked: true, recordVersion: 2, createdBy: 'op_uid' });
  await setDoc('cashDenominations', `${STATION_ID}_${TODAY}`, { stationId: STATION_ID, businessDate: TODAY, counts: { d500: 40, d200: 0, d100: 0, d50: 0, d20: 0, d10: 0, d5: 0, d2: 0, d1: 0, looseCoinsAmount: 0 }, physicalCashTotal: 20000, status: 'submitted', locked: false, recordVersion: 1, createdBy: 'op_uid' });
  await setDoc('tankerReceipts', 'rec_e2e_1', { stationId: STATION_ID, businessDate: TODAY, tankId: 'tank_ms_1', productCode: 'MS', invoiceNumber: 'IOCL-9001', quantityLitres: 10000, status: 'approved', locked: true, createdBy: 'sup_uid' });
  await setDoc('tankDips', 'dip_e2e_1', { stationId: STATION_ID, businessDate: TODAY, tankId: 'tank_ms_1', physicalDipLitres: 19480, status: 'approved', locked: true, createdBy: 'sup_uid' });
  await setDoc('stockAdjustments', 'adj_e2e_1', { stationId: STATION_ID, businessDate: TODAY, tankId: 'tank_ms_1', reason: 'Routine evaporation calibration', createdBy: 'own_uid' });
  await setDoc('lubricantTransactions', 'lt_e2e_1', { stationId: STATION_ID, businessDate: TODAY, productId: 'lube_1', entryType: 'sale', quantity: 2, totalAmount: 800, paymentChannel: 'cash', status: 'approved', locked: true, createdBy: 'op_uid' });
  await setDoc('lubricant2TMeterReadings', `2t_${STATION_ID}_${TODAY}_m1`, { stationId: STATION_ID, businessDate: TODAY, machineName: '2T Machine 1', openingMeter: 100, closingMeter: 105, salesLitres: 5, sellingRate: 120, salesAmount: 600, paymentChannel: 'cash', idempotencyKey: `2t_${STATION_ID}_${TODAY}_m1`, status: 'approved', locked: true, createdBy: 'op_uid' });
  await setDoc('pettyCashMovements', 'pcm_e2e_1', { stationId: STATION_ID, businessDate: TODAY, movementType: 'replenishment', amount: 1000, reason: 'Daily float top-up', status: 'approved', locked: true, createdBy: 'sup_uid' });

  // Isolated foreign station canary (station-other) — MUST NEVER leak into station-main UI!
  await setDoc('stations', OTHER_STATION_ID, {
    stationId: OTHER_STATION_ID, name: 'FOREIGN STATION CANARY', code: 'OTH-99', city: 'Madurai', state: 'Tamil Nadu', active: true,
  });
  await setDoc('creditCustomers', 'cust_other_canary', {
    customerId: 'cust_other_canary', stationId: OTHER_STATION_ID, displayName: 'CANARY FOREIGN FLEET', normalizedName: 'canary foreign fleet', isActive: true, ledgerVersion: 1, cachedOutstandingBalance: 77777,
  });
  await setDoc('retailTransactions', 'rtx_other_canary', {
    stationId: OTHER_STATION_ID, businessDate: TODAY, shiftId: 'shift_other', shiftName: 'Other Shift', operatorName: 'Other Op', status: 'approved', locked: true, totalMsLitres: 777, totalMsAmount: 77777, totalHsdLitres: 0, totalHsdAmount: 0, totalLitres: 777, totalAmount: 77777, readingCount: 1, recordVersion: 1, createdBy: 'other_uid',
  });
  console.log('E2E_SEED_OK');
})();
NODE_SEED

echo "=== 2. Opening Chromium against ${APP_URL} ==="
playwright-cli open --browser=chromium "${APP_URL}" >/dev/null
playwright-cli resize 1440 900 >/dev/null

sign_in_as() {
  EMAIL="$1"
  playwright-cli run-code "async page => {
    await page.waitForSelector('#auth-email', { timeout: 15000 });
    await page.fill('#auth-email', '${EMAIL}');
    await page.fill('#auth-password', 'FuelVision#Test2026!');
    await page.click('button[type=\"submit\"]');
    await page.waitForTimeout(2500);
  }" >/dev/null
}

sign_out_now() {
  playwright-cli run-code "async page => {
    const signOutBtn = page.locator('button:has-text(\"Sign Out\")').first();
    if (await signOutBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await signOutBtn.click();
      await page.waitForSelector('#auth-email', { timeout: 15000 });
    }
  }" >/dev/null
}

echo "=== 3. Role 1: Super Admin (kumar.selva.c@gmail.com) — 11-Collection Regression, Station Isolation, Financial Screens, Reports, Dark Mode & Viewports ==="
sign_in_as "kumar.selva.c@gmail.com"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.waitForTimeout(1800);
  const body = await page.innerText('body');
  if (/failed collection|permission-denied|Missing or insufficient permissions/i.test(body)) {
    throw new Error('REGRESSION: Super Admin Dashboard displayed permission failure!');
  }
  if (!/51,315\.00/.test(body)) {
    throw new Error('Expected seeded fuel sales ₹51,315.00 on Super Admin Dashboard!');
  }
  if (/CANARY FOREIGN FLEET|FOREIGN STATION CANARY|77,777/.test(body)) {
    throw new Error('STATION ISOLATION FAILURE: Foreign station canary data leaked into Dashboard!');
  }

  const screenExpectations = [
    { label: 'Retail MS & HSD', expectRegex: /51,315\.00|Morning Shift|P1/i },
    { label: 'Tank Stock & Dip', expectRegex: /MS Tank 1|10,000|19,480/i },
    { label: 'Collections', expectRegex: /PhonePe UPI|20,000/i },
    { label: 'Credit Ledger', expectRegex: /ABC Fleet Logistics|10,000/i, forbidRegex: /CANARY FOREIGN FLEET|77,777/i },
    { label: 'Cash Denominations', expectRegex: /20,000/i },
    { label: 'Expenses', expectRegex: /Station Maintenance|1,315/i },
    { label: 'Daily Summary', expectRegex: /51,315|20,000/i },
    { label: 'Lubricants', expectRegex: /2T Machine 1|Lubricant/i },
    { label: 'Reports & Audit', expectRegex: /1\. Daily Sales Report|16/i },
    { label: 'Super Admin', expectRegex: /H\. Modules[\s\S]*Report Configuration \(16 Reports\)|Report Configuration \(16 Reports\)[\s\S]*H\. Modules/i },
  ];

  for (const sc of screenExpectations) {
    const btn = page.locator('aside button, nav button').filter({ hasText: sc.label }).first();
    await btn.waitFor({ state: 'visible', timeout: 5000 });
    await btn.click();
    await page.waitForTimeout(800);
    const screenText = await page.innerText('body');
    if (!sc.expectRegex.test(screenText)) {
      throw new Error('Screen ' + sc.label + ' did not render expected financial/report content matching ' + sc.expectRegex);
    }
    if (sc.forbidRegex && sc.forbidRegex.test(screenText)) {
      throw new Error('STATION ISOLATION FAILURE on ' + sc.label + ': foreign station data leaked!');
    }
  }

  await page.locator('[data-testid="super-admin-vertical-nav"]').waitFor({ state: 'visible', timeout: 8000 });
  const darkBtn = page.locator('header button').filter({ hasText: /^Dark$/ }).first();
  await darkBtn.click();
  await page.waitForTimeout(400);
  const isDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  if (!isDark) throw new Error('Dark mode toggle failed!');
  const lightBtn = page.locator('header button').filter({ hasText: /^Light$/ }).first();
  await lightBtn.click();
  await page.waitForTimeout(300);
  console.log('SUPER_ADMIN_E2E_PASS');
}"

# Tablet and Mobile responsive overflow checks
for vp in "768 1024 tablet" "390 844 mobile"; do
  W=$(echo "$vp" | awk '{print $1}')
  H=$(echo "$vp" | awk '{print $2}')
  TAG=$(echo "$vp" | awk '{print $3}')
  playwright-cli resize "$W" "$H" >/dev/null
  playwright-cli run-code "async page => {
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    if (m.sw > m.cw + 2) throw new Error('Horizontal overflow on ${TAG}: ' + m.sw + ' > ' + m.cw);
    console.log('VIEWPORT_${TAG}_OK:' + m.sw + '/' + m.cw);
  }"
done
playwright-cli resize 1440 900 >/dev/null
sign_out_now

echo "=== 4. Role 2: Admin (admin@durai.in) — Parity EXCEPT H. Modules & Report Configuration ==="
sign_in_as "admin@durai.in"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const body = await page.innerText('body');
  if (/failed collection|permission-denied|Missing or insufficient permissions/i.test(body)) {
    throw new Error('Admin Dashboard displayed permission failure!');
  }
  const adminBtn = page.locator('aside button, nav button').filter({ hasText: /Admin/i }).first();
  await adminBtn.click();
  await page.waitForTimeout(800);
  const hModulesCount = await page.locator('button').filter({ hasText: /H\. Modules/i }).count();
  if (hModulesCount !== 0) throw new Error('Admin must NOT have H. Modules access!');
  const reportConfigCount = await page.locator('button').filter({ hasText: /Report Configuration/i }).count();
  if (reportConfigCount !== 0) throw new Error('Admin must NOT have Report Configuration tab access!');

  // Deep-link guard: direct &tab=reportConfig navigation MUST be blocked with Guided Access Denied
  await page.goto('${APP_URL}&tab=reportConfig');
  await page.waitForSelector('[data-testid=\"access-denied-banner\"]', { timeout: 15000 });
  const deniedText = await page.locator('[data-testid=\"access-denied-banner\"]').innerText();
  if (!/Report Configuration|Super Admin|Action Restricted|Access Denied/i.test(deniedText)) {
    throw new Error('Expected Guided Access Denied banner for Admin direct ?tab=reportConfig navigation!');
  }
  const reportConfigHeading = await page.locator('text=Authoritative 16-Report Inventory').count();
  if (reportConfigHeading !== 0) throw new Error('Report Configuration content leaked to Admin via deep link!');
  console.log('ADMIN_E2E_PASS');
}"
sign_out_now

echo "=== 5. Role 3: Owner (owner@durai.in) ==="
sign_in_as "owner@durai.in"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const body = await page.innerText('body');
  if (/failed collection|permission-denied|Missing or insufficient permissions/i.test(body)) {
    throw new Error('Owner Dashboard displayed permission failure!');
  }
  const adminCount = await page.locator('aside button, nav button').filter({ hasText: /Super Admin|Admin Config/i }).count();
  if (adminCount !== 0) throw new Error('Owner must not see Admin nav!');
  console.log('OWNER_E2E_PASS');
}"
sign_out_now

echo "=== 6. Role 4: Supervisor / Manager (sup@durai.in) ==="
sign_in_as "sup@durai.in"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const body = await page.innerText('body');
  if (/failed collection|permission-denied|Missing or insufficient permissions/i.test(body)) {
    throw new Error('Supervisor Dashboard displayed permission failure!');
  }
  console.log('SUPERVISOR_E2E_PASS');
}"
sign_out_now

echo "=== 7. Role 5: Shift Operator (op@durai.in) ==="
sign_in_as "op@durai.in"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const body = await page.innerText('body');
  if (/failed collection|permission-denied|Missing or insufficient permissions/i.test(body)) {
    throw new Error('Shift Operator Dashboard displayed permission failure!');
  }
  const adminCount = await page.locator('aside button, nav button').filter({ hasText: /Super Admin|Admin Config/i }).count();
  if (adminCount !== 0) throw new Error('Shift Operator must not see Admin nav!');
  console.log('OPERATOR_E2E_PASS');
}"
sign_out_now

echo "=== 7b. Module Settings Save, Browser Reload Persistence, Disabled-Module Enforcement (Expenses, Lubricants, Credit Ledger), and Historical Data Preservation ==="
sign_in_as "kumar.selva.c@gmail.com"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.locator('aside button, nav button').filter({ hasText: 'Super Admin' }).first().click();
  await page.waitForSelector('[data-testid=\"super-admin-vertical-nav\"]', { timeout: 10000 });
  await page.locator('[data-testid=\"admin-tab-modules\"]').click();
  await page.waitForSelector('[data-testid=\"save-module-settings-btn\"]', { timeout: 10000 });

  for (const modKey of ['expenses', 'lubricants', 'creditLedger']) {
    const toggle = page.locator('[data-testid=\"module-toggle-' + modKey + '\"]');
    if (await toggle.isChecked()) {
      await toggle.uncheck();
    }
  }
  await page.locator('[data-testid=\"save-module-settings-btn\"]').click();
  await page.waitForSelector('[data-testid=\"module-save-success\"]', { timeout: 15000 });

  // Hard browser reload to verify Cloud Function persistence!
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.locator('aside button, nav button').filter({ hasText: 'Super Admin' }).first().click();
  await page.waitForSelector('[data-testid=\"admin-tab-modules\"]', { timeout: 10000 });
  await page.locator('[data-testid=\"admin-tab-modules\"]').click();
  await page.waitForSelector('[data-testid=\"module-toggle-lubricants\"]', { timeout: 10000 });

  for (const modKey of ['expenses', 'lubricants', 'creditLedger']) {
    const isStillChecked = await page.locator('[data-testid=\"module-toggle-' + modKey + '\"]').isChecked();
    if (isStillChecked) throw new Error('PERSISTENCE FAILURE: ' + modKey + ' reverted to checked after reload!');
  }
  const superAdminNavCount = await page.locator('aside button, nav button').filter({ hasText: 'Super Admin' }).count();
  if (superAdminNavCount === 0) throw new Error('Super Admin lost Super Admin Console nav after toggling H. Modules!');

  // Super Admin MUST still be able to configure disabled modules (e.g. Lubricants Catalog tab)
  await page.locator('[data-testid=\"admin-tab-lubricantsCatalog\"]').click();
  await page.waitForTimeout(500);
  const lubeCatalogBody = await page.innerText('body');
  if (!/Servo 4T 1L|Lubricants Catalog/i.test(lubeCatalogBody)) {
    throw new Error('Super Admin must remain able to configure Lubricants Catalog while Lubricants module is disabled!');
  }
  console.log('SUPER_ADMIN_MODULE_SAVE_RELOAD_PERSIST_OK');
}"
sign_out_now

sign_in_as "admin@durai.in"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const body = await page.innerText('body');
  if (/failed collection|permission-denied|Missing or insufficient permissions/i.test(body)) {
    throw new Error('Admin Dashboard showed permission error when Lubricants & Credit Ledger were disabled!');
  }
  for (const label of ['Expenses', 'Lubricants', 'Credit Ledger']) {
    const cnt = await page.locator('aside button, nav button').filter({ hasText: new RegExp('^' + label + '$') }).count();
    if (cnt !== 0) throw new Error('Disabled ' + label + ' module still appeared in Admin sidebar nav!');
  }
  const expensesCardCount = await page.locator('[data-testid=\"dashboard-card-expenses\"]').count();
  if (expensesCardCount !== 0) throw new Error('Disabled Expenses KPI card still appeared on Admin Dashboard!');
  const viewExpensesBtnCount = await page.locator('button').filter({ hasText: /View Expenses/i }).count();
  if (viewExpensesBtnCount !== 0) throw new Error('Disabled View Expenses action still appeared on Admin Dashboard!');

  // Deep-link guard: direct ?screen=expenses, ?screen=lubricants, and ?screen=creditLedger MUST all be blocked with Guided Error Alert
  for (const sc of ['expenses', 'lubricants', 'creditLedger']) {
    await page.goto('${APP_URL}&screen=' + sc);
    await page.waitForSelector('[data-testid=\"access-denied-banner\"]', { timeout: 15000 });
    const deniedText = await page.locator('[data-testid=\"access-denied-banner\"]').innerText();
    if (!/Disabled|Super Admin|H\. Modules|Access Denied/i.test(deniedText)) {
      throw new Error('Expected Guided Disabled Module banner when Admin navigated directly to ?screen=' + sc);
    }
  }
  console.log('DISABLED_MODULES_FAIL_CLOSED_E2E_PASS');
}"
sign_out_now

echo "=== 7c. Independent Enable/Reload Cycles for Lubricants & Credit Ledger, Unrelated Flag Preservation, and Historical Data Intact ==="
sign_in_as "kumar.selva.c@gmail.com"
playwright-cli run-code "async page => {
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.locator('aside button, nav button').filter({ hasText: 'Super Admin' }).first().click();
  await page.waitForSelector('[data-testid=\"admin-tab-modules\"]', { timeout: 10000 });
  await page.locator('[data-testid=\"admin-tab-modules\"]').click();

  // Step 1: Enable Lubricants ONLY -> Save -> Reload -> verify Lubricants=ON while Credit Ledger=OFF & Expenses=OFF
  await page.locator('[data-testid=\"module-toggle-lubricants\"]').check();
  await page.locator('[data-testid=\"save-module-settings-btn\"]').click();
  await page.waitForSelector('[data-testid=\"module-save-success\"]', { timeout: 15000 });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.locator('aside button, nav button').filter({ hasText: 'Super Admin' }).first().click();
  await page.waitForSelector('[data-testid=\"admin-tab-modules\"]', { timeout: 10000 });
  await page.locator('[data-testid=\"admin-tab-modules\"]').click();
  if (!(await page.locator('[data-testid=\"module-toggle-lubricants\"]').isChecked())) {
    throw new Error('Lubricants failed to persist ENABLED after reload!');
  }
  if (await page.locator('[data-testid=\"module-toggle-creditLedger\"]').isChecked()) {
    throw new Error('Enabling Lubricants unexpectedly altered Credit Ledger flag!');
  }
  if (await page.locator('[data-testid=\"module-toggle-expenses\"]').isChecked()) {
    throw new Error('Enabling Lubricants unexpectedly altered Expenses flag!');
  }

  // Step 2: Enable Credit Ledger -> Save -> Reload -> verify BOTH Lubricants=ON & Credit Ledger=ON while Expenses=OFF
  await page.locator('[data-testid=\"module-toggle-creditLedger\"]').check();
  await page.locator('[data-testid=\"save-module-settings-btn\"]').click();
  await page.waitForSelector('[data-testid=\"module-save-success\"]', { timeout: 15000 });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Dashboard', { timeout: 15000 });
  await page.locator('aside button, nav button').filter({ hasText: 'Super Admin' }).first().click();
  await page.waitForSelector('[data-testid=\"admin-tab-modules\"]', { timeout: 10000 });
  await page.locator('[data-testid=\"admin-tab-modules\"]').click();
  if (!(await page.locator('[data-testid=\"module-toggle-lubricants\"]').isChecked())) {
    throw new Error('Lubricants lost ENABLED state when Credit Ledger was enabled!');
  }
  if (!(await page.locator('[data-testid=\"module-toggle-creditLedger\"]').isChecked())) {
    throw new Error('Credit Ledger failed to persist ENABLED after reload!');
  }
  if (await page.locator('[data-testid=\"module-toggle-expenses\"]').isChecked()) {
    throw new Error('Enabling Credit Ledger unexpectedly altered Expenses flag!');
  }

  // Step 3: Click Save again without changes -> idempotent save succeeds cleanly!
  await page.locator('[data-testid=\"save-module-settings-btn\"]').click();
  await page.waitForSelector('[data-testid=\"module-save-success\"]', { timeout: 15000 });
  const idempMsg = await page.locator('[data-testid=\"module-save-success\"]').innerText();
  if (!/already up to date/i.test(idempMsg)) {
    throw new Error('Expected idempotent unchanged confirmation message, got: ' + idempMsg);
  }

  // Step 4: Verify historical Credit Ledger & Lubricants records survived full disable/enable cycle
  await page.locator('aside button, nav button').filter({ hasText: 'Credit Ledger' }).first().click();
  await page.waitForTimeout(1000);
  const creditBody = await page.innerText('body');
  if (!/ABC Fleet Logistics/i.test(creditBody)) {
    throw new Error('Historical Credit Ledger record lost after disable/re-enable cycle!');
  }

  await page.locator('aside button, nav button').filter({ hasText: 'Lubricants' }).first().click();
  await page.waitForTimeout(1000);
  const lubeBody = await page.innerText('body');
  if (!/2T Machine 1/i.test(lubeBody)) {
    throw new Error('Historical Lubricants record lost after disable/re-enable cycle!');
  }
  console.log('MODULE_REENABLE_HISTORICAL_DATA_INTACT_OK');
}"
sign_out_now

echo "=== 8. Deactivated User Blocking (deactivated@durai.in) ==="
sign_in_as "deactivated@durai.in"
playwright-cli run-code "async page => {
  await page.waitForTimeout(2000);
  const body = await page.innerText('body');
  if (!/Station Access Restricted|deactivated/i.test(body) || /51,315\.00/.test(body)) {
    throw new Error('Deactivated user was not blocked cleanly!');
  }
  console.log('DEACTIVATED_BLOCK_E2E_PASS');
}"

echo "=== 9. Console Error Audit ==="
CONSOLE_OUT="$(playwright-cli console error)"
echo "$CONSOLE_OUT"
echo "$CONSOLE_OUT" | grep -q "Errors: 0" || { echo "Browser console errors detected!"; exit 1; }
echo "ALL_BROWSER_E2E_CHECKS_PASSED"
