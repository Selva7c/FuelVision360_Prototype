import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { AlertCircle, Database, Loader2 } from 'lucide-react';
import { AppShell, ThemeProvider, ToastProvider } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import {
  auth,
  DEFAULT_STATION_ID,
  isFirebaseConfigured,
  parseFriendlyError,
} from './firebase';
import { CashDenominationsScreen } from './screens/CashDenominationsScreen';
import { CollectionsScreen, CreditLedgerScreen } from './screens/CollectionsScreen';
import { DailySummaryScreen } from './screens/DailySummaryScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { ExpensesScreen } from './screens/ExpensesScreen';
import { LubricantsScreen } from './screens/LubricantsScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { SuperAdminScreen } from './screens/SuperAdminScreen';
import { RetailScreen, TankStockScreen } from './screens/RetailScreen';
import { canAccessScreen, resolveEffectiveRole } from './utils/calculations';
import { buildDefaultReportConfigMap } from './utils/exportReports';
import {
  DEFAULT_MODULE_CONFIG,
  ensureUserProfile,
  fetchMasterData,
  fetchStationOperationalData,
  initializeDefaultStationMasterData,
  recordSystemError,
  subscribeToStationStaff,
  type StationOperationalBundle,
} from './services/firestoreService';
import type { AppScreenId, MasterDataBundle, UserProfile } from './types/models';
import { DEFAULT_PETTY_CASH_FLOAT } from './utils/calculations';
import { getTodayISO } from './utils/formatting';

const EMPTY_MASTER: MasterDataBundle = {
  station: null,
  config: null,
  fuelProducts: [],
  rateHistory: [],
  dispensers: [],
  nozzles: [],
  tanks: [],
  shifts: [],
  paymentModes: [],
  expenseCategories: [],
  lubricantProducts: [],
  staff: [],
  creditCustomers: [],
  reportConfigurations: buildDefaultReportConfigMap(DEFAULT_STATION_ID),
  baselineReference: null,
};

const EMPTY_OPS: StationOperationalBundle = {
  transactions: [],
  readings: [],
  tankerReceipts: [],
  tankDips: [],
  stockAdjustments: [],
  collections: [],
  creditLedger: [],
  denominations: [],
  expenses: [],
  closings: [],
  lubricantTransactions: [],
  lubricant2TReadings: [],
  pettyCashMovements: [],
};

function FuelVisionApp() {
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [masterData, setMasterData] = useState<MasterDataBundle>(EMPTY_MASTER);
  const [opsData, setOpsData] = useState<StationOperationalBundle>(EMPTY_OPS);
  const [loadingData, setLoadingData] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staffSubError, setStaffSubError] = useState<string | null>(null);

  const [activeScreen, setActiveScreen] = useState<AppScreenId>('dashboard');
  const [businessDate, setBusinessDate] = useState<string>(getTodayISO());

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setAuthReady(true);
      return;
    }
    const unsub = onAuthStateChanged(auth, (u) => {
      setFbUser(u);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const isVerifiedUser = Boolean(fbUser && fbUser.emailVerified);

  const loadAllStationData = useCallback(async (user: User) => {
    setLoadingData(true);
    setLoadError(null);
    setStaffSubError(null);
    try {
      const profile = await ensureUserProfile(user);
      setUserProfile(profile);
      const resolvedRole = resolveEffectiveRole(user, profile);
      const sid = profile.stationId || DEFAULT_STATION_ID;
      const [master, ops] = await Promise.all([
        fetchMasterData(sid, resolvedRole),
        fetchStationOperationalData(sid),
      ]);
      setMasterData(master);
      setOpsData(ops);
    } catch (err) {
      const friendly = parseFriendlyError(err);
      setUserProfile(null);
      setMasterData(EMPTY_MASTER);
      setOpsData(EMPTY_OPS);
      setLoadError(friendly);
      recordSystemError({
        stationId: DEFAULT_STATION_ID,
        screen: 'global',
        operation: 'load_station_data',
        message: friendly,
        actorUid: user.uid,
        actorName: user.displayName || user.email || 'User',
      });
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && fbUser && fbUser.emailVerified) {
      void loadAllStationData(fbUser);
    } else if (authReady && !fbUser) {
      setUserProfile(null);
      setMasterData(EMPTY_MASTER);
      setOpsData(EMPTY_OPS);
      setLoadError(null);
      setStaffSubError(null);
    }
  }, [authReady, fbUser, loadAllStationData]);

  // Real-time Firestore listener for shared `staff` collection (only when active profile is verified)
  const stationId = userProfile?.stationId || DEFAULT_STATION_ID;
  const hasActiveProfile = Boolean(userProfile && userProfile.active === true);
  useEffect(() => {
    if (!authReady || !fbUser || !fbUser.emailVerified || !hasActiveProfile) return;
    const unsub = subscribeToStationStaff(
      stationId,
      (liveStaff) => {
        setStaffSubError(null);
        setMasterData((prev) => ({ ...prev, staff: liveStaff }));
      },
      (err) => {
        setStaffSubError(parseFriendlyError(err));
      }
    );
    return unsub;
  }, [authReady, fbUser, hasActiveProfile, stationId]);

  const effectiveRole = useMemo(
    () => resolveEffectiveRole(fbUser, userProfile),
    [fbUser, userProfile]
  );
  const isSuperAdmin = effectiveRole === 'super_admin';

  const modules = useMemo(
    () => ({ ...DEFAULT_MODULE_CONFIG, ...(masterData.config?.modules || {}) }),
    [masterData.config]
  );

  const roleModuleAccess = masterData.config?.roleModuleAccess;
  const adminTabVisibility = masterData.config?.adminTabVisibility;

  // Route guard: redirect away from disabled modules or unauthorized Admin/Super Admin screens
  useEffect(() => {
    const allowedScreens: AppScreenId[] = [
      'dashboard',
      'retail',
      'tankStock',
      'collections',
      'creditLedger',
      'cashDenominations',
      'expenses',
      'dailySummary',
      'lubricants',
      'reports',
      'admin',
      'superAdmin',
    ];
    const fallbackScreen =
      allowedScreens.find(
        (s) =>
          canAccessScreen(effectiveRole, s, roleModuleAccess, adminTabVisibility) &&
          !(s === 'admin' && effectiveRole === 'super_admin') &&
          (s === 'admin' || s === 'superAdmin' || modules[s as keyof typeof modules] !== false)
      ) || 'dashboard';

    if (!canAccessScreen(effectiveRole, activeScreen, roleModuleAccess, adminTabVisibility)) {
      if (activeScreen !== fallbackScreen) setActiveScreen(fallbackScreen);
      return;
    }
    if (activeScreen === 'admin' && effectiveRole === 'super_admin') {
      setActiveScreen('superAdmin');
      return;
    }
    if (
      activeScreen !== 'superAdmin' &&
      activeScreen !== 'admin' &&
      modules[activeScreen as keyof typeof modules] === false
    ) {
      if (activeScreen !== fallbackScreen) setActiveScreen(fallbackScreen);
    }
  }, [activeScreen, modules, effectiveRole, roleModuleAccess, adminTabVisibility]);

  const handleSignOut = async () => {
    if (auth) await signOut(auth);
  };

  const handleReloadAuthUser = async () => {
    if (!auth?.currentUser) return;
    await auth.currentUser.reload();
    setFbUser({ ...auth.currentUser } as User);
    if (auth.currentUser.emailVerified) {
      await loadAllStationData(auth.currentUser);
    }
  };

  const handleQuickInitialize = async () => {
    if (!fbUser || !userProfile || !isSuperAdmin) return;
    setBootstrapping(true);
    setLoadError(null);
    try {
      await initializeDefaultStationMasterData(
        userProfile.uid,
        userProfile.displayName,
        stationId,
        effectiveRole
      );
      await loadAllStationData(fbUser);
    } catch (err) {
      setLoadError(parseFriendlyError(err));
    } finally {
      setBootstrapping(false);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin text-slate-900" aria-hidden="true" />
          Connecting to FuelVision 360 — DURAI ENERGY FUELS...
        </div>
      </div>
    );
  }

  if (!isFirebaseConfigured || !fbUser || !isVerifiedUser) {
    return (
      <LoginScreen
        unverifiedUser={fbUser && !fbUser.emailVerified ? fbUser : null}
        onReloadAuthUser={handleReloadAuthUser}
        onSignOut={handleSignOut}
      />
    );
  }

  if (!userProfile && loadingData) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="w-4 h-4 animate-spin text-slate-900" aria-hidden="true" />
          Loading station records from Cloud Firestore...
        </div>
      </div>
    );
  }

  if (!userProfile || userProfile.active !== true) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl shadow-sm p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
            <div className="space-y-1">
              <h1 className="font-display text-base font-bold text-slate-900">
                Station Access Restricted
              </h1>
              <p className="text-xs text-slate-600 leading-relaxed">
                {loadError ||
                  'Your account is either deactivated or not provisioned for DURAI ENERGY FUELS. Contact a Station Admin or Super Admin.'}
              </p>
              <p className="text-[11px] font-mono text-slate-500 pt-1">
                Signed in as: {fbUser.email || fbUser.uid}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => void loadAllStationData(fbUser)}
              className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const effectiveProfile: UserProfile = userProfile;

  const pettyCashFloat = masterData.config?.pettyCashFloatAmount ?? DEFAULT_PETTY_CASH_FLOAT;
  const stationTimeZone = masterData.config?.timeZone || 'Asia/Kolkata';
  const currentDayClosing = opsData.closings.find((c) => c.businessDate === businessDate);
  const currentDayReopened = Boolean(
    currentDayClosing && currentDayClosing.status === 'open' && currentDayClosing.reopenApproved === true
  );
  const combinedIncompleteCollections = Array.from(
    new Set([
      ...(masterData.incompleteCollections || []),
      ...(opsData.incompleteCollections || []),
      ...(staffSubError ? ['staff'] : []),
    ])
  );
  const combinedFailedCollections = Array.from(
    new Set([
      ...(masterData.failedCollections || []),
      ...(opsData.failedCollections || []),
      ...(staffSubError ? ['staff'] : []),
    ])
  );
  const combinedFetchErrors: Record<string, string> = {
    ...(masterData.fetchErrors || {}),
    ...(opsData.fetchErrors || {}),
    ...(staffSubError ? { staff: staffSubError } : {}),
  };
  const combinedIsIncomplete = Boolean(
    masterData.isIncomplete || opsData.isIncomplete || combinedFailedCollections.length > 0
  );

  return (
    <AppShell
      activeScreen={activeScreen}
      onSelectScreen={setActiveScreen}
      businessDate={businessDate}
      onChangeBusinessDate={setBusinessDate}
      stationTimeZone={stationTimeZone}
      isDayReopened={currentDayReopened}
      modules={modules}
      roleModuleAccess={roleModuleAccess}
      adminTabVisibility={adminTabVisibility}
      station={masterData.station}
      userProfile={effectiveProfile}
      effectiveRole={effectiveRole}
      refreshing={loadingData}
      onRefresh={() => void loadAllStationData(fbUser)}
      onSignOut={() => void handleSignOut()}
    >
      {loadError && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg flex items-start gap-3 text-sm text-red-800 no-print">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
          <div>
            <div className="font-semibold">Firestore Operation Error</div>
            <p className="mt-0.5 text-xs leading-relaxed">{loadError}</p>
          </div>
        </div>
      )}

      {!loadingData && combinedFailedCollections.length > 0 && (
        <div className="mb-6 p-4 bg-red-50 border border-red-300 rounded-lg flex items-start gap-3 text-sm text-red-900 no-print">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-700" aria-hidden="true" />
          <div className="space-y-1">
            <div className="font-semibold">
              Database Retrieval Incomplete ({combinedFailedCollections.length} collection(s) failed to load)
            </div>
            <p className="text-xs leading-relaxed">
              Failed collections are NEVER treated as empty data. Affected: <strong>{combinedFailedCollections.join(', ')}</strong>.
              {' '}Check Firestore permissions, network connectivity, or composite indexes and click Refresh.
            </p>
            <div className="text-[11px] font-mono text-red-800 space-y-0.5">
              {combinedFailedCollections.slice(0, 4).map((col) => (
                <div key={col}>{col}: {combinedFetchErrors[col] || 'Query failed'}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      {!loadingData && !masterData.station && activeScreen !== 'superAdmin' && (
        <div className="mb-6 bg-amber-50 border border-amber-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4 no-print">
          <div className="space-y-1 max-w-2xl">
            <h2 className="font-display text-sm font-bold text-amber-950">
              First-Time Station Setup Required — DURAI ENERGY FUELS
            </h2>
            <p className="text-xs text-amber-900 leading-relaxed">
              {isSuperAdmin
                ? 'Initialize your station master records (MS/HSD products, tanks, dispensers, nozzles, shifts, payment modes, expense categories, and 16-report registry with Lubricants disabled by default).'
                : 'Your station master configuration has not been initialized yet. Please ask your Super Admin to complete the initial station setup.'}
            </p>
          </div>
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => void handleQuickInitialize()}
              disabled={bootstrapping}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
            >
              <Database className="w-4 h-4" aria-hidden="true" />
              {bootstrapping ? 'Initializing...' : 'Initialize Station Master Data'}
            </button>
          )}
        </div>
      )}

      {activeScreen === 'dashboard' && modules.dashboard && (
        <DashboardScreen
          businessDate={businessDate}
          modules={modules}
          pettyCashFloat={pettyCashFloat}
          tanks={masterData.tanks}
          nozzles={masterData.nozzles}
          creditCustomers={masterData.creditCustomers}
          transactions={opsData.transactions}
          readings={opsData.readings}
          tankerReceipts={opsData.tankerReceipts}
          tankDips={opsData.tankDips}
          stockAdjustments={opsData.stockAdjustments}
          collections={opsData.collections}
          creditLedger={opsData.creditLedger}
          expenses={opsData.expenses}
          denominations={opsData.denominations}
          closings={opsData.closings}
          onNavigate={setActiveScreen}
        />
      )}

      {activeScreen === 'retail' && modules.retail && (
        <RetailScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          transactions={opsData.transactions}
          readings={opsData.readings}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'tankStock' && modules.tankStock !== false && (
        <TankStockScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          readings={opsData.readings}
          tankerReceipts={opsData.tankerReceipts}
          tankDips={opsData.tankDips}
          stockAdjustments={opsData.stockAdjustments}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'collections' && modules.collections && (
        <CollectionsScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          collections={opsData.collections}
          readings={opsData.readings}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'creditLedger' && modules.creditLedger !== false && (
        <CreditLedgerScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          creditLedger={opsData.creditLedger}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'cashDenominations' && modules.cashDenominations && (
        <CashDenominationsScreen
          stationId={stationId}
          businessDate={businessDate}
          pettyCashFloat={pettyCashFloat}
          denominations={opsData.denominations}
          collections={opsData.collections}
          expenses={opsData.expenses}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'expenses' && modules.expenses && (
        <ExpensesScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          expenses={opsData.expenses}
          closings={opsData.closings}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'dailySummary' && modules.dailySummary && (
        <DailySummaryScreen
          stationId={stationId}
          businessDate={businessDate}
          pettyCashFloat={pettyCashFloat}
          onSelectBusinessDate={setBusinessDate}
          transactions={opsData.transactions}
          readings={opsData.readings}
          collections={opsData.collections}
          creditLedger={opsData.creditLedger}
          expenses={opsData.expenses}
          denominations={opsData.denominations}
          closings={opsData.closings}
          lubricantTransactions={opsData.lubricantTransactions}
          lubricant2TReadings={opsData.lubricant2TReadings}
          pettyCashMovements={opsData.pettyCashMovements}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'lubricants' && modules.lubricants && (
        <LubricantsScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          lubricantTransactions={opsData.lubricantTransactions}
          lubricant2TReadings={opsData.lubricant2TReadings}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'reports' && modules.reports && (
        <ReportsScreen
          stationId={stationId}
          masterData={masterData}
          transactions={opsData.transactions}
          readings={opsData.readings}
          tankerReceipts={opsData.tankerReceipts}
          tankDips={opsData.tankDips}
          stockAdjustments={opsData.stockAdjustments}
          collections={opsData.collections}
          creditLedger={opsData.creditLedger}
          expenses={opsData.expenses}
          denominations={opsData.denominations}
          closings={opsData.closings}
          lubricantTransactions={opsData.lubricantTransactions}
          lubricant2TReadings={opsData.lubricant2TReadings}
          pettyCashMovements={opsData.pettyCashMovements}
          isIncomplete={combinedIsIncomplete}
          incompleteCollections={combinedIncompleteCollections}
          failedCollections={combinedFailedCollections}
          fetchErrors={combinedFetchErrors}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
        />
      )}

      {activeScreen === 'admin' &&
        canAccessScreen(effectiveRole, 'admin', roleModuleAccess, adminTabVisibility) &&
        !isSuperAdmin && (
        <SuperAdminScreen
          panelMode="admin"
          stationId={stationId}
          masterData={masterData}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'superAdmin' && isSuperAdmin && (
        <SuperAdminScreen
          panelMode="super_admin"
          stationId={stationId}
          masterData={masterData}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}
    </AppShell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ToastProvider>
          <FuelVisionApp />
        </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
