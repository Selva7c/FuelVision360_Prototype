import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { AlertCircle, Database, Loader2, Lock } from 'lucide-react';
import {
  AppShell,
  ThemeProvider,
  ToastProvider,
  useRegisterErrorGuidanceContext,
} from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GuidedErrorAlert } from './components/GuidedErrorAlert';
import { LoginScreen } from './components/LoginScreen';
import { resolveGuidedError, type GuidedNavigationTarget } from './utils/errorCatalog';
import {
  auth,
  DEFAULT_STATION_ID,
  isFirebaseConfigured,
  parseFriendlyError,
  usingFirebaseEmulators,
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
import {
  canAccessAdminTab,
  canAccessScreen,
  DEFAULT_PETTY_CASH_FLOAT,
  isStationModuleEnabled,
  resolveCloudFunctionsEnabled,
  resolveEffectiveRole,
  resolveStationModulesFailClosed,
} from './utils/calculations';
import { buildDefaultReportConfigMap } from './utils/exportReports';
import {
  ensureUserProfile,
  fetchMasterData,
  fetchStationOperationalData,
  initializeDefaultStationMasterData,
  recordSystemError,
  saveCloudFunctionsSetting,
  setCloudFunctionsEnabled,
  subscribeToStationStaff,
  type StationOperationalBundle,
} from './services/firestoreService';
import type { AdminTabId, AppScreenId, MasterDataBundle, UserProfile } from './types/models';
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

const ALL_APP_SCREENS: readonly AppScreenId[] = [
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
] as const;

const KNOWN_ADMIN_TABS = new Set<AdminTabId>([
  'station',
  'products',
  'lubricantsCatalog',
  'dispensers',
  'tanks',
  'rates',
  'shifts',
  'paymentModes',
  'expenseCategories',
  'modules',
  'cloudFunctions',
  'general',
  'staffAudit',
  'rolesPermissions',
  'reportConfig',
  'errorLog',
  'productGuide',
  'screenFlow',
  'referenceLoader',
]);

function parseDeepLinkFromLocation(): { requestedScreen: string | null; requestedTab: string | null } {
  if (typeof window === 'undefined') return { requestedScreen: null, requestedTab: null };
  const params = new URLSearchParams(window.location.search);
  let requestedScreen = params.get('screen')?.trim() || null;
  let requestedTab = params.get('tab')?.trim() || null;

  const rawHash = window.location.hash.replace(/^#\/?/, '').trim();
  if (rawHash) {
    if (rawHash.includes('=')) {
      const hashParams = new URLSearchParams(rawHash);
      requestedScreen = requestedScreen || hashParams.get('screen')?.trim() || null;
      requestedTab = requestedTab || hashParams.get('tab')?.trim() || null;
    } else if (KNOWN_ADMIN_TABS.has(rawHash as AdminTabId)) {
      requestedTab = requestedTab || rawHash;
    } else {
      requestedScreen = requestedScreen || rawHash;
    }
  }
  return { requestedScreen, requestedTab };
}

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
  const [accessDeniedNotice, setAccessDeniedNotice] = useState<{ title: string; message: string } | null>(null);
  const [requestedAdminTab, setRequestedAdminTab] = useState<AdminTabId | null>(null);
  const [deepLinkRevision, setDeepLinkRevision] = useState(0);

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
      // Fetch master data first so stationConfig.modules gates operational reads fail-closed
      const master = await fetchMasterData(sid, resolvedRole);
      setCloudFunctionsEnabled(resolveCloudFunctionsEnabled(master.config, usingFirebaseEmulators));
      const resolvedModules = resolveStationModulesFailClosed(master.config?.modules);
      const ops = await fetchStationOperationalData(sid, {
        actorRole: resolvedRole,
        modules: resolvedModules,
      });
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
    () => resolveStationModulesFailClosed(masterData.config?.modules),
    [masterData.config]
  );

  const autoInitCloudFnRef = useRef<string | null>(null);

  // Keep live Cloud Functions routing flag synced with stationConfig (Option A OFF by default on AI Studio)
  useEffect(() => {
    setCloudFunctionsEnabled(resolveCloudFunctionsEnabled(masterData.config, usingFirebaseEmulators));
  }, [masterData.config]);

  // One-shot Option A persistence for non-emulator stations when Super Admin logs in and cloudFunctionsEnabled is unset
  useEffect(() => {
    if (
      usingFirebaseEmulators ||
      !isSuperAdmin ||
      !hasActiveProfile ||
      !userProfile ||
      !masterData.config ||
      typeof masterData.config.cloudFunctionsEnabled === 'boolean' ||
      autoInitCloudFnRef.current === stationId
    ) {
      return;
    }
    autoInitCloudFnRef.current = stationId;
    void saveCloudFunctionsSetting({
      stationId,
      enabled: false,
      actorUid: userProfile.uid,
      actorName: userProfile.displayName,
      actorRole: effectiveRole,
      reason: 'Auto-initialized Option A (Firestore Security Rules mode) for live station',
    })
      .then(() => {
        setMasterData((prev) =>
          prev.config ? { ...prev, config: { ...prev.config, cloudFunctionsEnabled: false } } : prev
        );
      })
      .catch(() => {
        // Non-blocking: Super Admin can still toggle manually in Cloud Functions tab
      });
  }, [isSuperAdmin, hasActiveProfile, userProfile, masterData.config, stationId, effectiveRole]);

  const roleModuleAccess = masterData.config?.roleModuleAccess;
  const adminTabVisibility = masterData.config?.adminTabVisibility;

  const fallbackScreen = useMemo<AppScreenId | null>(() => {
    const firstAllowed = ALL_APP_SCREENS.find(
      (s) =>
        canAccessScreen(effectiveRole, s, roleModuleAccess, adminTabVisibility, modules) &&
        !(s === 'admin' && effectiveRole === 'super_admin')
    );
    return firstAllowed ?? null;
  }, [effectiveRole, roleModuleAccess, adminTabVisibility, modules]);

  // Listen for direct browser URL hash/popstate changes to enforce deep-link route guards
  useEffect(() => {
    const onNavChange = () => setDeepLinkRevision((n) => n + 1);
    window.addEventListener('hashchange', onNavChange);
    window.addEventListener('popstate', onNavChange);
    return () => {
      window.removeEventListener('hashchange', onNavChange);
      window.removeEventListener('popstate', onNavChange);
    };
  }, []);

  // Deep-link guard: inspect ?screen=... / ?tab=... / #... once profile & stationConfig are loaded
  useEffect(() => {
    if (!authReady || !fbUser || !userProfile || loadingData) return;
    const { requestedScreen, requestedTab } = parseDeepLinkFromLocation();
    if (!requestedScreen && !requestedTab) return;

    const clearUrlLink = () => {
      if (typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
        const nextParams = new URLSearchParams(window.location.search);
        nextParams.delete('screen');
        nextParams.delete('tab');
        const qs = nextParams.toString();
        window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
      }
    };

    // 1. Direct Report Configuration or H. Modules deep-link enforcement
    const normalizedScreen = requestedScreen?.trim() || null;
    const normalizedTab = requestedTab?.trim() || null;
    const targetsReportConfig =
      normalizedScreen === 'reportConfig' || normalizedTab === 'reportConfig';
    const targetsModulesTab =
      normalizedScreen === 'modules' || normalizedTab === 'modules';
    const targetsCloudFunctionsTab =
      normalizedScreen === 'cloudFunctions' || normalizedTab === 'cloudFunctions';

    if (targetsReportConfig) {
      if (!isSuperAdmin) {
        setAccessDeniedNotice({
          title: 'Access Denied — Report Configuration (Super Admin Only)',
          message:
            'Report Configuration is locked exclusively to Super Admin. You have been redirected to an authorized screen.',
        });
        setRequestedAdminTab(null);
        if (fallbackScreen) setActiveScreen(fallbackScreen);
        clearUrlLink();
        return;
      }
      setAccessDeniedNotice(null);
      setActiveScreen('superAdmin');
      setRequestedAdminTab('reportConfig');
      return;
    }

    if (targetsModulesTab) {
      if (!isSuperAdmin) {
        setAccessDeniedNotice({
          title: 'Access Denied — H. Modules (Super Admin Only)',
          message:
            'Global module visibility settings (H. Modules) are restricted exclusively to Super Admin.',
        });
        setRequestedAdminTab(null);
        if (fallbackScreen) setActiveScreen(fallbackScreen);
        clearUrlLink();
        return;
      }
      setAccessDeniedNotice(null);
      setActiveScreen('superAdmin');
      setRequestedAdminTab('modules');
      return;
    }

    if (targetsCloudFunctionsTab) {
      if (!isSuperAdmin) {
        setAccessDeniedNotice({
          title: 'Access Denied — Cloud Functions (Super Admin Only)',
          message:
            'Cloud Functions & Backend Mode controls are restricted exclusively to Super Admin.',
        });
        setRequestedAdminTab(null);
        if (fallbackScreen) setActiveScreen(fallbackScreen);
        clearUrlLink();
        return;
      }
      setAccessDeniedNotice(null);
      setActiveScreen('superAdmin');
      setRequestedAdminTab('cloudFunctions');
      return;
    }

    // 2. Direct admin tab deep-link (?tab=...)
    if (normalizedTab && KNOWN_ADMIN_TABS.has(normalizedTab as AdminTabId)) {
      const tabId = normalizedTab as AdminTabId;
      if (!canAccessAdminTab(effectiveRole, tabId, adminTabVisibility, roleModuleAccess)) {
        setAccessDeniedNotice({
          title: 'Access Denied — Restricted Administrative Tab',
          message: `You do not have permission to access "${tabId}".`,
        });
        setRequestedAdminTab(null);
        if (fallbackScreen) setActiveScreen(fallbackScreen);
        clearUrlLink();
        return;
      }
      setAccessDeniedNotice(null);
      setActiveScreen(isSuperAdmin ? 'superAdmin' : 'admin');
      setRequestedAdminTab(tabId);
      return;
    }

    // 3. Direct screen deep-link (?screen=...)
    if (normalizedScreen && ALL_APP_SCREENS.includes(normalizedScreen as AppScreenId)) {
      const targetScreen = normalizedScreen as AppScreenId;
      if (targetScreen === 'superAdmin' && !isSuperAdmin) {
        setAccessDeniedNotice({
          title: 'Access Denied — Super Admin Console',
          message: 'Only Super Admin accounts may open the Super Admin Console.',
        });
        if (fallbackScreen) setActiveScreen(fallbackScreen);
        clearUrlLink();
        return;
      }
      if (targetScreen === 'admin' && isSuperAdmin) {
        setAccessDeniedNotice(null);
        setActiveScreen('superAdmin');
        return;
      }
      if (!canAccessScreen(effectiveRole, targetScreen, roleModuleAccess, adminTabVisibility, modules)) {
        setAccessDeniedNotice({
          title: 'Access Denied — Module Disabled or Unauthorized',
          message: `The requested screen ("${targetScreen}") is disabled in Super Admin module settings or restricted for your role.`,
        });
        if (fallbackScreen) setActiveScreen(fallbackScreen);
        clearUrlLink();
        return;
      }
      setAccessDeniedNotice(null);
      setActiveScreen(targetScreen);
    }
  }, [
    authReady,
    fbUser,
    userProfile,
    loadingData,
    isSuperAdmin,
    effectiveRole,
    roleModuleAccess,
    adminTabVisibility,
    modules,
    fallbackScreen,
    deepLinkRevision,
  ]);

  // Route guard: fail-closed redirect away from disabled modules or unauthorized screens
  useEffect(() => {
    if (!userProfile || loadingData) return;
    if (activeScreen === 'admin' && effectiveRole === 'super_admin') {
      setActiveScreen('superAdmin');
      return;
    }
    if (!canAccessScreen(effectiveRole, activeScreen, roleModuleAccess, adminTabVisibility, modules)) {
      if (fallbackScreen && activeScreen !== fallbackScreen) {
        setActiveScreen(fallbackScreen);
      }
    }
  }, [
    userProfile,
    loadingData,
    activeScreen,
    modules,
    effectiveRole,
    roleModuleAccess,
    adminTabVisibility,
    fallbackScreen,
  ]);

  const handleSelectScreen = useCallback(
    (nextScreen: AppScreenId) => {
      if (nextScreen === 'admin' && isSuperAdmin) {
        setAccessDeniedNotice(null);
        setActiveScreen('superAdmin');
        return;
      }
      if (!canAccessScreen(effectiveRole, nextScreen, roleModuleAccess, adminTabVisibility, modules)) {
        setAccessDeniedNotice({
          title: 'Access Denied — Module Disabled or Unauthorized',
          message: `The requested screen ("${nextScreen}") is disabled in Super Admin module settings or restricted for your role.`,
        });
        if (fallbackScreen && activeScreen !== fallbackScreen) {
          setActiveScreen(fallbackScreen);
        }
        return;
      }
      setAccessDeniedNotice(null);
      setActiveScreen(nextScreen);
    },
    [isSuperAdmin, effectiveRole, roleModuleAccess, adminTabVisibility, modules, fallbackScreen, activeScreen]
  );

  const handleGuidedNavigate = useCallback(
    (target: GuidedNavigationTarget) => {
      if (target.adminTab) {
        if (!canAccessAdminTab(effectiveRole, target.adminTab, adminTabVisibility, roleModuleAccess)) {
          setAccessDeniedNotice({
            title: 'Access Denied — Restricted Administrative Tab',
            message: `You do not have permission to open "${target.adminTab}".`,
          });
          return;
        }
        setAccessDeniedNotice(null);
        setRequestedAdminTab(target.adminTab);
        setActiveScreen(isSuperAdmin ? 'superAdmin' : 'admin');
        return;
      }
      handleSelectScreen(target.screen);
    },
    [effectiveRole, adminTabVisibility, roleModuleAccess, isSuperAdmin, handleSelectScreen]
  );

  useRegisterErrorGuidanceContext({
    role: effectiveRole,
    modules,
    roleModuleAccess,
    adminTabVisibility,
    onNavigate: handleGuidedNavigate,
  });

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
      onSelectScreen={handleSelectScreen}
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
      {accessDeniedNotice && (
        <div data-testid="access-denied-banner" className="mb-6">
          <GuidedErrorAlert
            error={resolveGuidedError(accessDeniedNotice.message, {
              explicitCode: accessDeniedNotice.title.toLowerCase().includes('module')
                ? 'FV_MOD_DISABLED'
                : 'FV_RBAC_PERMISSION_DENIED',
              role: effectiveRole,
              screen: activeScreen,
              modules,
              roleModuleAccess,
              adminTabVisibility,
            })}
            viewerRole={effectiveRole}
            onNavigate={handleGuidedNavigate}
            onDismiss={() => setAccessDeniedNotice(null)}
          />
        </div>
      )}

      {loadError && (
        <div className="mb-6">
          <GuidedErrorAlert
            error={resolveGuidedError(loadError, {
              role: effectiveRole,
              screen: activeScreen,
              operation: 'load_station_data',
              modules,
              roleModuleAccess,
              adminTabVisibility,
            })}
            viewerRole={effectiveRole}
            onNavigate={handleGuidedNavigate}
            onRetry={() => void loadAllStationData(fbUser)}
            onDismiss={() => setLoadError(null)}
          />
        </div>
      )}

      {!loadingData && combinedFailedCollections.length > 0 && (
        <div className="mb-6">
          <GuidedErrorAlert
            error={resolveGuidedError(
              `Database retrieval incomplete for ${combinedFailedCollections.join(', ')}: ${Object.values(combinedFetchErrors).slice(0, 2).join('; ')}`,
              {
                explicitCode: 'FV_DB_INCOMPLETE_LOAD',
                role: effectiveRole,
                screen: activeScreen,
                operation: 'fetch_station_collections',
                modules,
                roleModuleAccess,
                adminTabVisibility,
              }
            )}
            viewerRole={effectiveRole}
            onNavigate={handleGuidedNavigate}
            onRetry={() => void loadAllStationData(fbUser)}
          />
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

      {!loadingData &&
        masterData.station &&
        !canAccessScreen(effectiveRole, activeScreen, roleModuleAccess, adminTabVisibility, modules) && (
          <div
            role="alert"
            data-testid="module-access-blocked-card"
            className="bg-white border border-slate-200 rounded-lg p-8 text-center max-w-xl mx-auto my-8 space-y-3"
          >
            <div className="w-10 h-10 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto">
              <Lock className="w-5 h-5 text-amber-700" aria-hidden="true" />
            </div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Module Access Disabled or Restricted
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              This screen is currently disabled in Super Admin module settings or restricted for your role. Contact your Super Admin to enable required operational modules.
            </p>
            {fallbackScreen && fallbackScreen !== activeScreen && (
              <button
                type="button"
                onClick={() => handleSelectScreen(fallbackScreen)}
                className="inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800"
              >
                Return to Available Screen
              </button>
            )}
          </div>
        )}

      {activeScreen === 'dashboard' &&
        isStationModuleEnabled(modules, 'dashboard') &&
        canAccessScreen(effectiveRole, 'dashboard', roleModuleAccess, adminTabVisibility, modules) && (
        <DashboardScreen
          businessDate={businessDate}
          modules={modules}
          effectiveRole={effectiveRole}
          roleModuleAccess={roleModuleAccess}
          adminTabVisibility={adminTabVisibility}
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
          onNavigate={handleSelectScreen}
        />
      )}

      {activeScreen === 'retail' &&
        isStationModuleEnabled(modules, 'retail') &&
        canAccessScreen(effectiveRole, 'retail', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'tankStock' &&
        isStationModuleEnabled(modules, 'tankStock') &&
        canAccessScreen(effectiveRole, 'tankStock', roleModuleAccess, adminTabVisibility, modules) && (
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
          canOpenDispensersTab={canAccessAdminTab(effectiveRole, 'dispensers', adminTabVisibility, roleModuleAccess)}
          onOpenDispenserSetup={() =>
            handleGuidedNavigate({
              screen: isSuperAdmin ? 'superAdmin' : 'admin',
              adminTab: 'dispensers',
              label: 'Open C. Dispensers & Nozzles',
            })
          }
          onDataChanged={() => loadAllStationData(fbUser)}
        />
      )}

      {activeScreen === 'collections' &&
        isStationModuleEnabled(modules, 'collections') &&
        canAccessScreen(effectiveRole, 'collections', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'creditLedger' &&
        isStationModuleEnabled(modules, 'creditLedger') &&
        canAccessScreen(effectiveRole, 'creditLedger', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'cashDenominations' &&
        isStationModuleEnabled(modules, 'cashDenominations') &&
        canAccessScreen(effectiveRole, 'cashDenominations', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'expenses' &&
        isStationModuleEnabled(modules, 'expenses') &&
        canAccessScreen(effectiveRole, 'expenses', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'dailySummary' &&
        isStationModuleEnabled(modules, 'dailySummary') &&
        canAccessScreen(effectiveRole, 'dailySummary', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'lubricants' &&
        isStationModuleEnabled(modules, 'lubricants') &&
        canAccessScreen(effectiveRole, 'lubricants', roleModuleAccess, adminTabVisibility, modules) && (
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

      {activeScreen === 'reports' &&
        isStationModuleEnabled(modules, 'reports') &&
        canAccessScreen(effectiveRole, 'reports', roleModuleAccess, adminTabVisibility, modules) && (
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
        canAccessScreen(effectiveRole, 'admin', roleModuleAccess, adminTabVisibility, modules) &&
        !isSuperAdmin && (
        <SuperAdminScreen
          panelMode="admin"
          stationId={stationId}
          masterData={masterData}
          userProfile={effectiveProfile}
          effectiveRole={effectiveRole}
          requestedTab={requestedAdminTab}
          onBlockedTabAccess={(tabId) =>
            setAccessDeniedNotice({
              title:
                tabId === 'reportConfig'
                  ? 'Access Denied — Report Configuration (Super Admin Only)'
                  : tabId === 'cloudFunctions'
                    ? 'Access Denied — Cloud Functions (Super Admin Only)'
                    : 'Access Denied — Restricted Administrative Tab',
              message:
                tabId === 'reportConfig'
                  ? 'Report Configuration is locked exclusively to Super Admin.'
                  : tabId === 'cloudFunctions'
                    ? 'Cloud Functions & Backend Mode controls are locked exclusively to Super Admin.'
                    : `You do not have permission to access "${tabId}".`,
            })
          }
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
          requestedTab={requestedAdminTab}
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
