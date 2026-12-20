import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { AlertCircle, Database, Loader2 } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import {
  auth,
  BOOTSTRAPPED_SUPER_ADMIN_EMAIL,
  DEFAULT_STATION_ID,
  isFirebaseConfigured,
  parseFriendlyError,
} from './firebase';
import { CashDenominationsScreen } from './screens/CashDenominationsScreen';
import { CollectionsScreen } from './screens/CollectionsScreen';
import { DailySummaryScreen } from './screens/DailySummaryScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { ExpensesScreen } from './screens/ExpensesScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { RetailScreen } from './screens/RetailScreen';
import { SuperAdminScreen } from './screens/SuperAdminScreen';
import {
  DEFAULT_MODULE_CONFIG,
  ensureUserProfile,
  fetchMasterData,
  fetchStationOperationalData,
  initializeDefaultStationMasterData,
  type StationOperationalBundle,
} from './services/firestoreService';
import type { AppScreenId, MasterDataBundle, UserProfile } from './types/models';
import { getTodayISO } from './utils/formatting';

const EMPTY_MASTER: MasterDataBundle = {
  station: null,
  config: null,
  fuelProducts: [],
  rateHistory: [],
  dispensers: [],
  nozzles: [],
  shifts: [],
  paymentModes: [],
  expenseCategories: [],
};

const EMPTY_OPS: StationOperationalBundle = {
  transactions: [],
  readings: [],
  collections: [],
  denominations: [],
  expenses: [],
  closings: [],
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
    try {
      const profile = await ensureUserProfile(user);
      setUserProfile(profile);
      const sid = profile.stationId || DEFAULT_STATION_ID;
      const [master, ops] = await Promise.all([
        fetchMasterData(sid),
        fetchStationOperationalData(sid),
      ]);
      setMasterData(master);
      setOpsData(ops);
    } catch (err) {
      setLoadError(parseFriendlyError(err));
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
    }
  }, [authReady, fbUser, loadAllStationData]);

  const isSuperAdmin = useMemo(() => {
    if (!fbUser || !fbUser.emailVerified) return false;
    if (fbUser.email?.toLowerCase() === BOOTSTRAPPED_SUPER_ADMIN_EMAIL.toLowerCase()) return true;
    return userProfile?.role === 'super_admin' && userProfile.active;
  }, [fbUser, userProfile]);

  const modules = useMemo(
    () => ({ ...DEFAULT_MODULE_CONFIG, ...(masterData.config?.modules || {}) }),
    [masterData.config]
  );

  // Redirect away from a disabled module or unauthorized Super Admin screen
  useEffect(() => {
    if (activeScreen === 'superAdmin' && !isSuperAdmin) {
      setActiveScreen('dashboard');
      return;
    }
    if (activeScreen !== 'superAdmin' && !modules[activeScreen]) {
      const fallbackOrder: Array<Exclude<AppScreenId, 'superAdmin'>> = [
        'dashboard',
        'retail',
        'collections',
        'cashDenominations',
        'expenses',
        'dailySummary',
        'reports',
      ];
      const next = fallbackOrder.find((s) => modules[s]);
      if (next) setActiveScreen(next);
      else if (isSuperAdmin) setActiveScreen('superAdmin');
    }
  }, [activeScreen, modules, isSuperAdmin]);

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
    if (!fbUser || !userProfile) return;
    setBootstrapping(true);
    setLoadError(null);
    try {
      await initializeDefaultStationMasterData(
        userProfile.uid,
        userProfile.displayName,
        userProfile.stationId || DEFAULT_STATION_ID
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
          Connecting to FuelVision 360...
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

  const effectiveProfile: UserProfile = userProfile ?? {
    uid: fbUser.uid,
    stationId: DEFAULT_STATION_ID,
    displayName: fbUser.displayName || fbUser.email || 'Staff',
    email: fbUser.email || '',
    role: isSuperAdmin ? 'super_admin' : 'operator',
    active: true,
  };

  const stationId = effectiveProfile.stationId || DEFAULT_STATION_ID;

  return (
    <AppShell
      activeScreen={activeScreen}
      onSelectScreen={setActiveScreen}
      businessDate={businessDate}
      onChangeBusinessDate={setBusinessDate}
      modules={modules}
      station={masterData.station}
      userProfile={effectiveProfile}
      isSuperAdmin={isSuperAdmin}
      refreshing={loadingData}
      onRefresh={() => void loadAllStationData(fbUser)}
      onSignOut={() => void handleSignOut()}
    >
      {loadError && (
        <div className="mb-6 p-4 bg-red-50 border border-red-200 rounded-lg flex items-start gap-3 text-sm text-red-800">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
          <div>
            <div className="font-semibold">Firestore Operation Error</div>
            <p className="mt-0.5 text-xs leading-relaxed">{loadError}</p>
          </div>
        </div>
      )}

      {!loadingData && !masterData.station && activeScreen !== 'superAdmin' && (
        <div className="mb-6 bg-amber-50 border border-amber-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="font-display text-sm font-bold text-amber-950">
              First-Time Station Setup Required
            </h2>
            <p className="text-xs text-amber-900 leading-relaxed">
              {isSuperAdmin
                ? 'Initialize your station master records (MS/HSD products, dispensers, nozzles, shifts, payment modes, expense categories, and default module settings with Lubricants disabled) to begin entering daily shifts.'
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
          transactions={opsData.transactions}
          readings={opsData.readings}
          collections={opsData.collections}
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
          isSuperAdmin={isSuperAdmin}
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
          isSuperAdmin={isSuperAdmin}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'cashDenominations' && modules.cashDenominations && (
        <CashDenominationsScreen
          stationId={stationId}
          businessDate={businessDate}
          denominations={opsData.denominations}
          collections={opsData.collections}
          expenses={opsData.expenses}
          userProfile={effectiveProfile}
          isSuperAdmin={isSuperAdmin}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'expenses' && modules.expenses && (
        <ExpensesScreen
          stationId={stationId}
          businessDate={businessDate}
          masterData={masterData}
          expenses={opsData.expenses}
          userProfile={effectiveProfile}
          isSuperAdmin={isSuperAdmin}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'dailySummary' && modules.dailySummary && (
        <DailySummaryScreen
          stationId={stationId}
          businessDate={businessDate}
          onSelectBusinessDate={setBusinessDate}
          transactions={opsData.transactions}
          readings={opsData.readings}
          collections={opsData.collections}
          expenses={opsData.expenses}
          denominations={opsData.denominations}
          closings={opsData.closings}
          userProfile={effectiveProfile}
          isSuperAdmin={isSuperAdmin}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'reports' && modules.reports && (
        <ReportsScreen
          masterData={masterData}
          transactions={opsData.transactions}
          readings={opsData.readings}
          collections={opsData.collections}
          expenses={opsData.expenses}
          denominations={opsData.denominations}
          closings={opsData.closings}
        />
      )}

      {activeScreen === 'superAdmin' && isSuperAdmin && (
        <SuperAdminScreen
          stationId={stationId}
          masterData={masterData}
          userProfile={effectiveProfile}
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}
    </AppShell>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FuelVisionApp />
    </ErrorBoundary>
  );
}
