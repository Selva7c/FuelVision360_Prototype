import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BOOTSTRAPPED_SUPER_ADMIN_EMAIL,
  db,
  DEFAULT_STATION_ID,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import type {
  AuditLog,
  CashDenomination,
  CollectionEntry,
  DailyClosing,
  DenominationCounts,
  Dispenser,
  ExpenseCategory,
  ExpenseEntry,
  FuelProduct,
  FuelProductCode,
  FuelRateHistory,
  MasterDataBundle,
  ModuleConfig,
  Nozzle,
  PaymentMode,
  RetailNozzleReading,
  RetailStatus,
  RetailTransaction,
  Shift,
  Station,
  StationConfig,
  UserProfile,
  UserRole,
} from '../types/models';
import { getTodayISO, roundTo } from '../utils/formatting';

export const DEFAULT_MODULE_CONFIG: ModuleConfig = {
  dashboard: true,
  retail: true,
  collections: true,
  cashDenominations: true,
  expenses: true,
  dailySummary: true,
  reports: true,
  lubricants: false, // STRICT REQUIREMENT: Disabled by default
};

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function clampStr(val: string | undefined, max: number): string {
  if (!val) return '';
  return val.trim().slice(0, max);
}

// ---------------------------------------------------------------------------
// Audit Logging
// ---------------------------------------------------------------------------
export async function logAuditEvent(params: {
  stationId: string;
  action: string;
  entityType: string;
  entityId: string;
  businessDate?: string;
  summary: string;
  actorUid: string;
  actorName: string;
}): Promise<void> {
  const id = makeId('aud');
  const path = `auditLogs/${id}`;
  try {
    const payload: Record<string, unknown> = {
      stationId: params.stationId,
      action: clampStr(params.action, 60) || 'action',
      entityType: clampStr(params.entityType, 60) || 'record',
      entityId: clampStr(params.entityId, 128) || id,
      summary: clampStr(params.summary, 300) || 'Operational action recorded',
      actorUid: params.actorUid,
      actorName: clampStr(params.actorName, 100) || 'Staff',
      createdAt: serverTimestamp(),
    };
    if (params.businessDate) {
      payload.businessDate = params.businessDate.slice(0, 10);
    }
    await setDoc(doc(db, 'auditLogs', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchAuditLogs(stationId: string): Promise<AuditLog[]> {
  const path = 'auditLogs';
  try {
    const q = query(collection(db, path), where('stationId', '==', stationId), limit(150));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))
      .sort((a, b) => {
        const at = (a.createdAt as { seconds?: number } | undefined)?.seconds ?? 0;
        const bt = (b.createdAt as { seconds?: number } | undefined)?.seconds ?? 0;
        return bt - at;
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

// ---------------------------------------------------------------------------
// User Profiles & RBAC
// ---------------------------------------------------------------------------
export async function ensureUserProfile(fbUser: User): Promise<UserProfile> {
  const path = `users/${fbUser.uid}`;
  try {
    const ref = doc(db, 'users', fbUser.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }
    const isBootstrapped =
      fbUser.email?.toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase() &&
      fbUser.emailVerified;
    const role: UserRole = isBootstrapped ? 'super_admin' : 'operator';
    const profile: UserProfile = {
      uid: fbUser.uid,
      stationId: DEFAULT_STATION_ID,
      displayName: clampStr(fbUser.displayName || fbUser.email?.split('@')[0] || 'Station User', 100),
      email: clampStr(fbUser.email || 'user@station.local', 150),
      role,
      active: true,
    };
    await setDoc(ref, {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchStationUsers(stationId: string): Promise<UserProfile[]> {
  const path = 'users';
  try {
    const q = query(collection(db, path), where('stationId', '==', stationId), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as UserProfile);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateUserRoleAndStatus(
  targetUser: UserProfile,
  updates: { role: UserRole; active: boolean; displayName: string },
  actorUid: string,
  actorName: string
): Promise<void> {
  const path = `users/${targetUser.uid}`;
  try {
    await updateDoc(doc(db, 'users', targetUser.uid), {
      displayName: clampStr(updates.displayName, 100) || targetUser.displayName,
      role: updates.role,
      active: updates.active,
      updatedAt: serverTimestamp(),
    });
    await logAuditEvent({
      stationId: targetUser.stationId,
      action: 'update_user_access',
      entityType: 'user',
      entityId: targetUser.uid,
      summary: `Updated ${targetUser.email} role to ${updates.role} (${updates.active ? 'active' : 'disabled'})`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ---------------------------------------------------------------------------
// Master Data Bootstrap & Fetch
// ---------------------------------------------------------------------------
export async function initializeDefaultStationMasterData(
  actorUid: string,
  actorName: string,
  stationId = DEFAULT_STATION_ID
): Promise<void> {
  const today = getTodayISO();
  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.set(doc(db, 'stations', stationId), {
    stationId,
    name: 'Sri Lakshmi Fuel Station',
    address: 'NH-44 Main Highway, Industrial Area, Bengaluru, Karnataka',
    phone: '+91 98450 12345',
    email: 'accounts@srilakshmifuels.in',
    businessDetails: 'Retail Petrol & Diesel Outlet — Single Station Deployment',
    oilCompany: 'Indian Oil Corporation Ltd.',
    dealerCode: 'IOCL-FV360-001',
    updatedAt: now,
    updatedBy: actorUid,
  });

  batch.set(doc(db, 'stationConfig', stationId), {
    stationId,
    modules: { ...DEFAULT_MODULE_CONFIG },
    currency: 'INR',
    currencySymbol: '₹',
    dateFormat: 'DD-MM-YYYY',
    reportFooterNote: 'Computer-generated statement from FuelVision 360. Verify against original meter logs and bank advices.',
    allowOperatorEditDrafts: true,
    requireClosingRemarks: false,
    updatedAt: now,
    updatedBy: actorUid,
  });

  // Fuel Products (MS & HSD)
  batch.set(doc(db, 'fuelProducts', 'prod_ms'), {
    stationId,
    code: 'MS',
    name: 'Motor Spirit (Petrol)',
    unit: 'Litres',
    currentRate: 102.63,
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'fuelProducts', 'prod_hsd'), {
    stationId,
    code: 'HSD',
    name: 'High Speed Diesel',
    unit: 'Litres',
    currentRate: 94.24,
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });

  // Initial Rate History
  batch.set(doc(db, 'fuelRateHistory', 'rate_init_ms'), {
    stationId,
    productId: 'prod_ms',
    productCode: 'MS',
    rate: 102.63,
    effectiveDate: today,
    remarks: 'Initial station selling rate',
    createdAt: now,
    createdBy: actorUid,
  });
  batch.set(doc(db, 'fuelRateHistory', 'rate_init_hsd'), {
    stationId,
    productId: 'prod_hsd',
    productCode: 'HSD',
    rate: 94.24,
    effectiveDate: today,
    remarks: 'Initial station selling rate',
    createdAt: now,
    createdBy: actorUid,
  });

  // Dispensers & Nozzles
  batch.set(doc(db, 'dispensers', 'disp_1'), {
    stationId,
    code: 'DU-01',
    name: 'Dispenser Island 1',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'dispensers', 'disp_2'), {
    stationId,
    code: 'DU-02',
    name: 'Dispenser Island 2',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });

  batch.set(doc(db, 'nozzles', 'noz_1'), {
    stationId,
    dispenserId: 'disp_1',
    dispenserName: 'Dispenser Island 1',
    nozzleNumber: 'N1 (MS)',
    productCode: 'MS',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'nozzles', 'noz_2'), {
    stationId,
    dispenserId: 'disp_1',
    dispenserName: 'Dispenser Island 1',
    nozzleNumber: 'N2 (HSD)',
    productCode: 'HSD',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'nozzles', 'noz_3'), {
    stationId,
    dispenserId: 'disp_2',
    dispenserName: 'Dispenser Island 2',
    nozzleNumber: 'N3 (MS)',
    productCode: 'MS',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'nozzles', 'noz_4'), {
    stationId,
    dispenserId: 'disp_2',
    dispenserName: 'Dispenser Island 2',
    nozzleNumber: 'N4 (HSD)',
    productCode: 'HSD',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });

  // Shifts
  batch.set(doc(db, 'shifts', 'shift_1'), {
    stationId,
    name: 'Shift 1 (Morning)',
    startTime: '06:00',
    endTime: '14:00',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'shifts', 'shift_2'), {
    stationId,
    name: 'Shift 2 (Evening)',
    startTime: '14:00',
    endTime: '22:00',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });
  batch.set(doc(db, 'shifts', 'shift_3'), {
    stationId,
    name: 'Shift 3 (Night)',
    startTime: '22:00',
    endTime: '06:00',
    active: true,
    updatedAt: now,
    updatedBy: actorUid,
  });

  // Payment Modes
  const defaultModes: Array<{
    id: string;
    name: string;
    category: 'cash' | 'digital' | 'credit';
    requiresReference: boolean;
    trackBankSettlement: boolean;
  }> = [
    { id: 'pm_cash', name: 'Cash', category: 'cash', requiresReference: false, trackBankSettlement: false },
    { id: 'pm_paytm', name: 'Paytm', category: 'digital', requiresReference: true, trackBankSettlement: true },
    { id: 'pm_upi', name: 'UPI', category: 'digital', requiresReference: true, trackBankSettlement: true },
    { id: 'pm_card', name: 'Card / POS', category: 'digital', requiresReference: true, trackBankSettlement: true },
    { id: 'pm_credit', name: 'Credit', category: 'credit', requiresReference: true, trackBankSettlement: false },
  ];
  for (const m of defaultModes) {
    batch.set(doc(db, 'paymentModes', m.id), {
      stationId,
      name: m.name,
      category: m.category,
      requiresReference: m.requiresReference,
      trackBankSettlement: m.trackBankSettlement,
      active: true,
      updatedAt: now,
      updatedBy: actorUid,
    });
  }

  // Expense Categories
  const defaultCats = [
    { id: 'ec_refreshments', name: 'Staff Tea & Refreshments', description: 'Daily shift tea, water, and snacks for pump staff' },
    { id: 'ec_electricity', name: 'Electricity & Generator Fuel', description: 'Power bills, diesel for backup DG set, electrical repairs' },
    { id: 'ec_maintenance', name: 'Dispenser & Yard Maintenance', description: 'Nozzle parts, calibration support, forecourt cleaning' },
    { id: 'ec_stationery', name: 'Stationery & Receipt Rolls', description: 'POS paper rolls, registers, printed credit slips' },
    { id: 'ec_misc', name: 'Miscellaneous Petty Cash', description: 'Approved minor day-to-day operational outlays' },
  ];
  for (const c of defaultCats) {
    batch.set(doc(db, 'expenseCategories', c.id), {
      stationId,
      name: c.name,
      description: c.description,
      active: true,
      updatedAt: now,
      updatedBy: actorUid,
    });
  }

  batch.set(doc(db, 'auditLogs', makeId('aud')), {
    stationId,
    action: 'initialize_station',
    entityType: 'station',
    entityId: stationId,
    businessDate: today,
    summary: 'Initialized default FuelVision 360 station master data (MS/HSD, 2 dispensers, 4 nozzles, shifts, payment modes, expense categories).',
    actorUid,
    actorName: clampStr(actorName, 100) || 'Super Admin',
    createdAt: now,
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'station_bootstrap_batch');
  }
}

export async function fetchMasterData(stationId = DEFAULT_STATION_ID): Promise<MasterDataBundle> {
  try {
    const [
      stationSnap,
      configSnap,
      productsSnap,
      ratesSnap,
      dispensersSnap,
      nozzlesSnap,
      shiftsSnap,
      modesSnap,
      catsSnap,
    ] = await Promise.all([
      getDoc(doc(db, 'stations', stationId)),
      getDoc(doc(db, 'stationConfig', stationId)),
      getDocs(query(collection(db, 'fuelProducts'), where('stationId', '==', stationId), limit(20))),
      getDocs(query(collection(db, 'fuelRateHistory'), where('stationId', '==', stationId), limit(200))),
      getDocs(query(collection(db, 'dispensers'), where('stationId', '==', stationId), limit(50))),
      getDocs(query(collection(db, 'nozzles'), where('stationId', '==', stationId), limit(100))),
      getDocs(query(collection(db, 'shifts'), where('stationId', '==', stationId), limit(30))),
      getDocs(query(collection(db, 'paymentModes'), where('stationId', '==', stationId), limit(50))),
      getDocs(query(collection(db, 'expenseCategories'), where('stationId', '==', stationId), limit(100))),
    ]);

    const fuelProducts = productsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<FuelProduct, 'id'>) }))
      .sort((a, b) => a.code.localeCompare(b.code));

    const rateHistory = ratesSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<FuelRateHistory, 'id'>) }))
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));

    const dispensers = dispensersSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Dispenser, 'id'>) }))
      .sort((a, b) => a.code.localeCompare(b.code));

    const nozzles = nozzlesSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Nozzle, 'id'>) }))
      .sort((a, b) => a.nozzleNumber.localeCompare(b.nozzleNumber));

    const shifts = shiftsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Shift, 'id'>) }))
      .sort((a, b) => a.startTime.localeCompare(b.startTime));

    const paymentModes = modesSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentMode, 'id'>) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const expenseCategories = catsSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<ExpenseCategory, 'id'>) }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      station: stationSnap.exists() ? ({ id: stationSnap.id, ...(stationSnap.data() as Omit<Station, 'id'>) }) : null,
      config: configSnap.exists() ? ({ id: configSnap.id, ...(configSnap.data() as Omit<StationConfig, 'id'>) }) : null,
      fuelProducts,
      rateHistory,
      dispensers,
      nozzles,
      shifts,
      paymentModes,
      expenseCategories,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'masterData');
  }
}

// ---------------------------------------------------------------------------
// Super Admin Configuration Writes
// ---------------------------------------------------------------------------
export async function saveStationDetails(
  station: Omit<Station, 'updatedAt' | 'updatedBy'>,
  actorUid: string,
  actorName: string
): Promise<void> {
  const path = `stations/${station.stationId}`;
  try {
    await setDoc(doc(db, 'stations', station.stationId), {
      stationId: station.stationId,
      name: clampStr(station.name, 120),
      address: clampStr(station.address, 300),
      phone: clampStr(station.phone, 40),
      email: clampStr(station.email, 120),
      businessDetails: clampStr(station.businessDetails, 300),
      oilCompany: clampStr(station.oilCompany, 80),
      dealerCode: clampStr(station.dealerCode, 64),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: station.stationId,
      action: 'update_station_details',
      entityType: 'station',
      entityId: station.stationId,
      summary: `Updated station details for ${station.name}`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveStationConfig(
  config: Omit<StationConfig, 'updatedAt' | 'updatedBy'>,
  actorUid: string,
  actorName: string
): Promise<void> {
  const path = `stationConfig/${config.stationId}`;
  try {
    await setDoc(doc(db, 'stationConfig', config.stationId), {
      stationId: config.stationId,
      modules: {
        dashboard: Boolean(config.modules.dashboard),
        retail: Boolean(config.modules.retail),
        collections: Boolean(config.modules.collections),
        cashDenominations: Boolean(config.modules.cashDenominations),
        expenses: Boolean(config.modules.expenses),
        dailySummary: Boolean(config.modules.dailySummary),
        reports: Boolean(config.modules.reports),
        lubricants: Boolean(config.modules.lubricants),
      },
      currency: clampStr(config.currency, 10) || 'INR',
      currencySymbol: clampStr(config.currencySymbol, 6) || '₹',
      dateFormat: clampStr(config.dateFormat, 20) || 'DD-MM-YYYY',
      reportFooterNote: clampStr(config.reportFooterNote, 250),
      allowOperatorEditDrafts: Boolean(config.allowOperatorEditDrafts),
      requireClosingRemarks: Boolean(config.requireClosingRemarks),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: config.stationId,
      action: 'update_station_config',
      entityType: 'stationConfig',
      entityId: config.stationId,
      summary: `Updated station module settings (Lubricants: ${config.modules.lubricants ? 'ENABLED' : 'DISABLED'}) and general preferences`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveFuelProduct(
  product: Omit<FuelProduct, 'updatedAt' | 'updatedBy'>,
  actorUid: string,
  actorName: string
): Promise<void> {
  const path = `fuelProducts/${product.id}`;
  try {
    await setDoc(doc(db, 'fuelProducts', product.id), {
      stationId: product.stationId,
      code: product.code,
      name: clampStr(product.name, 80),
      unit: clampStr(product.unit, 20) || 'Litres',
      currentRate: roundTo(Math.max(0, Number(product.currentRate)), 2),
      active: Boolean(product.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: product.stationId,
      action: 'save_fuel_product',
      entityType: 'fuelProduct',
      entityId: product.id,
      summary: `Updated fuel product ${product.code} (${product.name}) — ${product.active ? 'Active' : 'Disabled'}`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateFuelRateWithHistory(params: {
  stationId: string;
  product: FuelProduct;
  newRate: number;
  effectiveDate: string;
  remarks?: string;
  actorUid: string;
  actorName: string;
}): Promise<void> {
  const rateId = makeId('rate');
  const rateVal = roundTo(Math.max(0, Number(params.newRate)), 2);
  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.update(doc(db, 'fuelProducts', params.product.id), {
    currentRate: rateVal,
    updatedAt: now,
    updatedBy: params.actorUid,
  });

  batch.set(doc(db, 'fuelRateHistory', rateId), {
    stationId: params.stationId,
    productId: params.product.id,
    productCode: params.product.code,
    rate: rateVal,
    effectiveDate: params.effectiveDate,
    remarks: clampStr(params.remarks, 200),
    createdAt: now,
    createdBy: params.actorUid,
  });

  try {
    await batch.commit();
    await logAuditEvent({
      stationId: params.stationId,
      action: 'update_fuel_rate',
      entityType: 'fuelRateHistory',
      entityId: rateId,
      businessDate: params.effectiveDate,
      summary: `Updated ${params.product.code} selling rate to ₹${rateVal.toFixed(2)} effective ${params.effectiveDate}`,
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `fuelRateHistory/${rateId}`);
  }
}

export async function saveDispenser(
  dispenser: Omit<Dispenser, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = dispenser.id || makeId('disp');
  const path = `dispensers/${id}`;
  try {
    await setDoc(doc(db, 'dispensers', id), {
      stationId: dispenser.stationId,
      code: clampStr(dispenser.code, 32),
      name: clampStr(dispenser.name, 80),
      active: Boolean(dispenser.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: dispenser.stationId,
      action: 'save_dispenser',
      entityType: 'dispenser',
      entityId: id,
      summary: `Saved dispenser ${dispenser.code} (${dispenser.name})`,
      actorUid,
      actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveNozzle(
  nozzle: Omit<Nozzle, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = nozzle.id || makeId('noz');
  const path = `nozzles/${id}`;
  try {
    await setDoc(doc(db, 'nozzles', id), {
      stationId: nozzle.stationId,
      dispenserId: nozzle.dispenserId,
      dispenserName: clampStr(nozzle.dispenserName, 80),
      nozzleNumber: clampStr(nozzle.nozzleNumber, 32),
      productCode: nozzle.productCode,
      active: Boolean(nozzle.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: nozzle.stationId,
      action: 'save_nozzle',
      entityType: 'nozzle',
      entityId: id,
      summary: `Saved nozzle ${nozzle.nozzleNumber} (${nozzle.productCode}) on ${nozzle.dispenserName}`,
      actorUid,
      actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveShift(
  shift: Omit<Shift, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = shift.id || makeId('shift');
  const path = `shifts/${id}`;
  try {
    await setDoc(doc(db, 'shifts', id), {
      stationId: shift.stationId,
      name: clampStr(shift.name, 60),
      startTime: clampStr(shift.startTime, 10),
      endTime: clampStr(shift.endTime, 10),
      active: Boolean(shift.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: shift.stationId,
      action: 'save_shift',
      entityType: 'shift',
      entityId: id,
      summary: `Saved shift ${shift.name} (${shift.startTime}–${shift.endTime})`,
      actorUid,
      actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function savePaymentMode(
  mode: Omit<PaymentMode, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = mode.id || makeId('pm');
  const path = `paymentModes/${id}`;
  try {
    await setDoc(doc(db, 'paymentModes', id), {
      stationId: mode.stationId,
      name: clampStr(mode.name, 60),
      category: mode.category,
      requiresReference: Boolean(mode.requiresReference),
      trackBankSettlement: Boolean(mode.trackBankSettlement),
      active: Boolean(mode.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: mode.stationId,
      action: 'save_payment_mode',
      entityType: 'paymentMode',
      entityId: id,
      summary: `Saved payment mode ${mode.name} (${mode.category})`,
      actorUid,
      actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveExpenseCategory(
  cat: Omit<ExpenseCategory, 'id' | 'updatedAt' | 'updatedBy'> & { id?: string },
  actorUid: string,
  actorName: string
): Promise<string> {
  const id = cat.id || makeId('ec');
  const path = `expenseCategories/${id}`;
  try {
    await setDoc(doc(db, 'expenseCategories', id), {
      stationId: cat.stationId,
      name: clampStr(cat.name, 80),
      description: clampStr(cat.description, 200),
      active: Boolean(cat.active),
      updatedAt: serverTimestamp(),
      updatedBy: actorUid,
    });
    await logAuditEvent({
      stationId: cat.stationId,
      action: 'save_expense_category',
      entityType: 'expenseCategory',
      entityId: id,
      summary: `Saved expense category ${cat.name}`,
      actorUid,
      actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// Operational Data Fetch (Station-wide bounded queries to avoid composite index issues)
// ---------------------------------------------------------------------------
export interface StationOperationalBundle {
  transactions: RetailTransaction[];
  readings: RetailNozzleReading[];
  collections: CollectionEntry[];
  denominations: CashDenomination[];
  expenses: ExpenseEntry[];
  closings: DailyClosing[];
}

export async function fetchStationOperationalData(
  stationId = DEFAULT_STATION_ID
): Promise<StationOperationalBundle> {
  try {
    const [txSnap, readSnap, colSnap, denomSnap, expSnap, closeSnap] = await Promise.all([
      getDocs(query(collection(db, 'retailTransactions'), where('stationId', '==', stationId), limit(400))),
      getDocs(query(collection(db, 'retailNozzleReadings'), where('stationId', '==', stationId), limit(1500))),
      getDocs(query(collection(db, 'collections'), where('stationId', '==', stationId), limit(1000))),
      getDocs(query(collection(db, 'cashDenominations'), where('stationId', '==', stationId), limit(400))),
      getDocs(query(collection(db, 'expenses'), where('stationId', '==', stationId), limit(1000))),
      getDocs(query(collection(db, 'dailyClosings'), where('stationId', '==', stationId), limit(400))),
    ]);

    return {
      transactions: txSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<RetailTransaction, 'id'>) }))
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate)),
      readings: readSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<RetailNozzleReading, 'id'>) }))
        .sort((a, b) => a.nozzleNumber.localeCompare(b.nozzleNumber)),
      collections: colSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<CollectionEntry, 'id'>) }))
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate)),
      denominations: denomSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<CashDenomination, 'id'>) }))
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate)),
      expenses: expSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<ExpenseEntry, 'id'>) }))
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate)),
      closings: closeSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<DailyClosing, 'id'>) }))
        .sort((a, b) => b.businessDate.localeCompare(a.businessDate)),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'operationalData');
  }
}

// ---------------------------------------------------------------------------
// Screen 2: Retail MS & HSD Shift Entry
// ---------------------------------------------------------------------------
export interface RetailReadingDraftInput {
  id?: string;
  dispenserId: string;
  dispenserName: string;
  nozzleId: string;
  nozzleNumber: string;
  productCode: FuelProductCode;
  openingReading: number;
  closingReading: number;
  testingQty: number;
  netLitres: number;
  sellingRate: number;
  salesAmount: number;
}

export async function saveRetailShiftEntry(params: {
  existingTransaction: RetailTransaction | null;
  existingReadingIds: string[];
  stationId: string;
  businessDate: string;
  shiftId: string;
  shiftName: string;
  operatorName: string;
  status: RetailStatus;
  remarks: string;
  totals: {
    msLitres: number;
    msAmount: number;
    hsdLitres: number;
    hsdAmount: number;
    totalLitres: number;
    totalAmount: number;
  };
  readings: RetailReadingDraftInput[];
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const isUpdate = Boolean(params.existingTransaction);
  const txId = params.existingTransaction?.id || makeId('rtx');
  const batch = writeBatch(db);
  const now = serverTimestamp();

  const txRef = doc(db, 'retailTransactions', txId);

  if (isUpdate && params.existingTransaction) {
    batch.update(txRef, {
      shiftId: params.shiftId,
      shiftName: clampStr(params.shiftName, 80),
      operatorName: clampStr(params.operatorName, 100),
      status: params.status,
      totalMsLitres: roundTo(params.totals.msLitres, 3),
      totalMsAmount: roundTo(params.totals.msAmount, 2),
      totalHsdLitres: roundTo(params.totals.hsdLitres, 3),
      totalHsdAmount: roundTo(params.totals.hsdAmount, 2),
      totalLitres: roundTo(params.totals.totalLitres, 3),
      totalAmount: roundTo(params.totals.totalAmount, 2),
      readingCount: params.readings.length,
      remarks: clampStr(params.remarks, 300),
      updatedAt: now,
      updatedBy: params.actorUid,
    });
  } else {
    batch.set(txRef, {
      stationId: params.stationId,
      businessDate: params.businessDate,
      shiftId: params.shiftId,
      shiftName: clampStr(params.shiftName, 80),
      operatorName: clampStr(params.operatorName, 100),
      status: params.status,
      totalMsLitres: roundTo(params.totals.msLitres, 3),
      totalMsAmount: roundTo(params.totals.msAmount, 2),
      totalHsdLitres: roundTo(params.totals.hsdLitres, 3),
      totalHsdAmount: roundTo(params.totals.hsdAmount, 2),
      totalLitres: roundTo(params.totals.totalLitres, 3),
      totalAmount: roundTo(params.totals.totalAmount, 2),
      readingCount: params.readings.length,
      remarks: clampStr(params.remarks, 300),
      createdAt: now,
      createdBy: params.actorUid,
      updatedAt: now,
      updatedBy: params.actorUid,
    });
  }

  const incomingIds = new Set<string>();
  for (const r of params.readings) {
    const isExistingReading = Boolean(r.id && params.existingReadingIds.includes(r.id));
    const readingId = isExistingReading && r.id ? r.id : makeId('rnr');
    incomingIds.add(readingId);
    const rRef = doc(db, 'retailNozzleReadings', readingId);

    if (isExistingReading) {
      batch.update(rRef, {
        openingReading: roundTo(r.openingReading, 3),
        closingReading: roundTo(r.closingReading, 3),
        testingQty: roundTo(r.testingQty, 3),
        netLitres: roundTo(r.netLitres, 3),
        sellingRate: roundTo(r.sellingRate, 2),
        salesAmount: roundTo(r.salesAmount, 2),
        status: params.status,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    } else {
      batch.set(rRef, {
        stationId: params.stationId,
        transactionId: txId,
        businessDate: params.businessDate,
        shiftId: params.shiftId,
        dispenserId: r.dispenserId,
        dispenserName: clampStr(r.dispenserName, 80),
        nozzleId: r.nozzleId,
        nozzleNumber: clampStr(r.nozzleNumber, 32),
        productCode: r.productCode,
        openingReading: roundTo(r.openingReading, 3),
        closingReading: roundTo(r.closingReading, 3),
        testingQty: roundTo(r.testingQty, 3),
        netLitres: roundTo(r.netLitres, 3),
        sellingRate: roundTo(r.sellingRate, 2),
        salesAmount: roundTo(r.salesAmount, 2),
        status: params.status,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    }
  }

  for (const oldId of params.existingReadingIds) {
    if (!incomingIds.has(oldId)) {
      batch.delete(doc(db, 'retailNozzleReadings', oldId));
    }
  }

  try {
    await batch.commit();
    await logAuditEvent({
      stationId: params.stationId,
      action: params.status === 'submitted' ? 'submit_retail_shift' : 'save_retail_draft',
      entityType: 'retailTransaction',
      entityId: txId,
      businessDate: params.businessDate,
      summary: `${params.status.toUpperCase()} retail shift ${params.shiftName}: MS ${params.totals.msLitres.toFixed(2)} L, HSD ${params.totals.hsdLitres.toFixed(2)} L (Total ₹${params.totals.totalAmount.toFixed(2)})`,
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
    return txId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `retailTransactions/${txId}`);
  }
}

export async function deleteRetailShift(
  tx: RetailTransaction,
  readingIds: string[],
  actorUid: string,
  actorName: string
): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'retailTransactions', tx.id));
  for (const rid of readingIds) {
    batch.delete(doc(db, 'retailNozzleReadings', rid));
  }
  try {
    await batch.commit();
    await logAuditEvent({
      stationId: tx.stationId,
      action: 'delete_retail_shift',
      entityType: 'retailTransaction',
      entityId: tx.id,
      businessDate: tx.businessDate,
      summary: `Deleted retail shift ${tx.shiftName} (${tx.status}) for ${tx.businessDate}`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `retailTransactions/${tx.id}`);
  }
}

// ---------------------------------------------------------------------------
// Screen 3: Collections
// ---------------------------------------------------------------------------
export async function saveCollectionEntry(params: {
  existing: CollectionEntry | null;
  stationId: string;
  businessDate: string;
  paymentMode: PaymentMode;
  amount: number;
  referenceNumber: string;
  settlementStatus: 'na' | 'pending' | 'settled';
  bankSettlementRef: string;
  remarks: string;
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const id = params.existing?.id || makeId('col');
  const path = `collections/${id}`;
  const now = serverTimestamp();

  try {
    if (params.existing) {
      await updateDoc(doc(db, 'collections', id), {
        paymentModeId: params.paymentMode.id,
        paymentModeName: clampStr(params.paymentMode.name, 60),
        modeCategory: params.paymentMode.category,
        amount: roundTo(Math.max(0, params.amount), 2),
        referenceNumber: clampStr(params.referenceNumber, 100),
        settlementStatus: params.settlementStatus,
        bankSettlementRef: clampStr(params.bankSettlementRef, 100),
        remarks: clampStr(params.remarks, 300),
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    } else {
      await setDoc(doc(db, 'collections', id), {
        stationId: params.stationId,
        businessDate: params.businessDate,
        paymentModeId: params.paymentMode.id,
        paymentModeName: clampStr(params.paymentMode.name, 60),
        modeCategory: params.paymentMode.category,
        amount: roundTo(Math.max(0, params.amount), 2),
        referenceNumber: clampStr(params.referenceNumber, 100),
        settlementStatus: params.settlementStatus,
        bankSettlementRef: clampStr(params.bankSettlementRef, 100),
        remarks: clampStr(params.remarks, 300),
        status: 'active',
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    }

    await logAuditEvent({
      stationId: params.stationId,
      action: params.existing ? 'update_collection' : 'create_collection',
      entityType: 'collection',
      entityId: id,
      businessDate: params.businessDate,
      summary: `${params.existing ? 'Updated' : 'Recorded'} ${params.paymentMode.name} (${params.paymentMode.category}) ₹${roundTo(params.amount, 2).toFixed(2)}`,
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCollectionEntry(
  entry: CollectionEntry,
  actorUid: string,
  actorName: string
): Promise<void> {
  const path = `collections/${entry.id}`;
  try {
    await deleteDoc(doc(db, 'collections', entry.id));
    await logAuditEvent({
      stationId: entry.stationId,
      action: 'delete_collection',
      entityType: 'collection',
      entityId: entry.id,
      businessDate: entry.businessDate,
      summary: `Deleted ${entry.paymentModeName} collection of ₹${entry.amount.toFixed(2)}`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Screen 4: Cash Denominations
// ---------------------------------------------------------------------------
export async function saveCashDenomination(params: {
  existing: CashDenomination | null;
  stationId: string;
  businessDate: string;
  counts: DenominationCounts;
  physicalCashTotal: number;
  expectedCashSnapshot: number;
  differenceSnapshot: number;
  remarks: string;
  status: 'draft' | 'submitted';
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const id = `${params.stationId}_${params.businessDate}`;
  const path = `cashDenominations/${id}`;
  const now = serverTimestamp();

  const cleanCounts: DenominationCounts = {
    d500: Math.max(0, Math.floor(params.counts.d500 || 0)),
    d200: Math.max(0, Math.floor(params.counts.d200 || 0)),
    d100: Math.max(0, Math.floor(params.counts.d100 || 0)),
    d50: Math.max(0, Math.floor(params.counts.d50 || 0)),
    d20: Math.max(0, Math.floor(params.counts.d20 || 0)),
    d10: Math.max(0, Math.floor(params.counts.d10 || 0)),
    d5: Math.max(0, Math.floor(params.counts.d5 || 0)),
    d2: Math.max(0, Math.floor(params.counts.d2 || 0)),
    d1: Math.max(0, Math.floor(params.counts.d1 || 0)),
  };

  try {
    if (params.existing) {
      await updateDoc(doc(db, 'cashDenominations', id), {
        counts: cleanCounts,
        physicalCashTotal: roundTo(params.physicalCashTotal, 2),
        expectedCashSnapshot: roundTo(params.expectedCashSnapshot, 2),
        differenceSnapshot: roundTo(params.differenceSnapshot, 2),
        remarks: clampStr(params.remarks, 300),
        status: params.status,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    } else {
      await setDoc(doc(db, 'cashDenominations', id), {
        stationId: params.stationId,
        businessDate: params.businessDate,
        counts: cleanCounts,
        physicalCashTotal: roundTo(params.physicalCashTotal, 2),
        expectedCashSnapshot: roundTo(params.expectedCashSnapshot, 2),
        differenceSnapshot: roundTo(params.differenceSnapshot, 2),
        remarks: clampStr(params.remarks, 300),
        status: params.status,
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    }

    await logAuditEvent({
      stationId: params.stationId,
      action: params.status === 'submitted' ? 'submit_cash_denomination' : 'save_cash_denomination',
      entityType: 'cashDenomination',
      entityId: id,
      businessDate: params.businessDate,
      summary: `Saved cash denomination (${params.status}): Physical ₹${params.physicalCashTotal.toFixed(2)} vs Expected ₹${params.expectedCashSnapshot.toFixed(2)} (Diff ₹${params.differenceSnapshot.toFixed(2)})`,
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// Screen 5: Expenses
// ---------------------------------------------------------------------------
export async function saveExpenseEntry(params: {
  existing: ExpenseEntry | null;
  stationId: string;
  businessDate: string;
  category: ExpenseCategory;
  description: string;
  amount: number;
  paymentMode: PaymentMode;
  vendorName: string;
  billNumber: string;
  remarks: string;
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const id = params.existing?.id || makeId('exp');
  const path = `expenses/${id}`;
  const now = serverTimestamp();

  try {
    if (params.existing) {
      await updateDoc(doc(db, 'expenses', id), {
        categoryId: params.category.id,
        categoryName: clampStr(params.category.name, 80),
        description: clampStr(params.description, 200),
        amount: roundTo(Math.max(0, params.amount), 2),
        paymentModeId: params.paymentMode.id,
        paymentModeName: clampStr(params.paymentMode.name, 60),
        modeCategory: params.paymentMode.category,
        vendorName: clampStr(params.vendorName, 120),
        billNumber: clampStr(params.billNumber, 80),
        remarks: clampStr(params.remarks, 300),
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    } else {
      await setDoc(doc(db, 'expenses', id), {
        stationId: params.stationId,
        businessDate: params.businessDate,
        categoryId: params.category.id,
        categoryName: clampStr(params.category.name, 80),
        description: clampStr(params.description, 200),
        amount: roundTo(Math.max(0, params.amount), 2),
        paymentModeId: params.paymentMode.id,
        paymentModeName: clampStr(params.paymentMode.name, 60),
        modeCategory: params.paymentMode.category,
        vendorName: clampStr(params.vendorName, 120),
        billNumber: clampStr(params.billNumber, 80),
        remarks: clampStr(params.remarks, 300),
        status: 'active',
        createdAt: now,
        createdBy: params.actorUid,
        updatedAt: now,
        updatedBy: params.actorUid,
      });
    }

    await logAuditEvent({
      stationId: params.stationId,
      action: params.existing ? 'update_expense' : 'create_expense',
      entityType: 'expense',
      entityId: id,
      businessDate: params.businessDate,
      summary: `${params.existing ? 'Updated' : 'Recorded'} expense (${params.category.name}): ₹${roundTo(params.amount, 2).toFixed(2)} — ${params.description}`,
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteExpenseEntry(
  entry: ExpenseEntry,
  actorUid: string,
  actorName: string
): Promise<void> {
  const path = `expenses/${entry.id}`;
  try {
    await deleteDoc(doc(db, 'expenses', entry.id));
    await logAuditEvent({
      stationId: entry.stationId,
      action: 'delete_expense',
      entityType: 'expense',
      entityId: entry.id,
      businessDate: entry.businessDate,
      summary: `Deleted expense (${entry.categoryName}) ₹${entry.amount.toFixed(2)}`,
      actorUid,
      actorName,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Screen 6: Daily Closing & Reconciliation
// ---------------------------------------------------------------------------
export async function saveDailyClosingRecord(params: {
  existing: DailyClosing | null;
  stationId: string;
  businessDate: string;
  status: 'open' | 'closed' | 'verified';
  msLitres: number;
  msAmount: number;
  hsdLitres: number;
  hsdAmount: number;
  totalFuelSales: number;
  cashCollections: number;
  digitalCollections: number;
  creditSales: number;
  totalCollections: number;
  totalExpenses: number;
  expectedCash: number;
  actualCash: number;
  cashDifference: number;
  remarks: string;
  actorUid: string;
  actorName: string;
}): Promise<string> {
  const id = `${params.stationId}_${params.businessDate}`;
  const path = `dailyClosings/${id}`;
  const now = serverTimestamp();

  const body = {
    status: params.status,
    msLitres: roundTo(params.msLitres, 3),
    msAmount: roundTo(params.msAmount, 2),
    hsdLitres: roundTo(params.hsdLitres, 3),
    hsdAmount: roundTo(params.hsdAmount, 2),
    totalFuelSales: roundTo(params.totalFuelSales, 2),
    cashCollections: roundTo(params.cashCollections, 2),
    digitalCollections: roundTo(params.digitalCollections, 2),
    creditSales: roundTo(params.creditSales, 2),
    totalCollections: roundTo(params.totalCollections, 2),
    totalExpenses: roundTo(params.totalExpenses, 2),
    expectedCash: roundTo(params.expectedCash, 2),
    actualCash: roundTo(params.actualCash, 2),
    cashDifference: roundTo(params.cashDifference, 2),
    remarks: clampStr(params.remarks, 400),
    updatedAt: now,
    updatedBy: params.actorUid,
  };

  try {
    if (params.existing) {
      await updateDoc(doc(db, 'dailyClosings', id), body);
    } else {
      await setDoc(doc(db, 'dailyClosings', id), {
        stationId: params.stationId,
        businessDate: params.businessDate,
        ...body,
        createdAt: now,
        createdBy: params.actorUid,
      });
    }

    await logAuditEvent({
      stationId: params.stationId,
      action: `daily_closing_${params.status}`,
      entityType: 'dailyClosing',
      entityId: id,
      businessDate: params.businessDate,
      summary: `Daily closing marked ${params.status.toUpperCase()} for ${params.businessDate} — Fuel Sales ₹${params.totalFuelSales.toFixed(2)}, Cash Diff ₹${params.cashDifference.toFixed(2)}`,
      actorUid: params.actorUid,
      actorName: params.actorName,
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
