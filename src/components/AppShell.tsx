import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Info,
  BookOpen,
  Calendar,
  ClipboardCheck,
  Database,
  Droplets,
  FileBarChart2,
  Fuel,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  Wallet,
  X,
} from 'lucide-react';
import { canAccessScreen, getStationTodayISO, isStationModuleEnabled, ROLE_LABELS } from '../utils/calculations';
import { recordSystemError } from '../services/firestoreService';
import {
  resolveGuidedError,
  type GuidedError,
  type GuidedErrorContext,
  type GuidedNavigationTarget,
} from '../utils/errorCatalog';
import { GuidedErrorAlert } from './GuidedErrorAlert';
import type {
  AdminTabVisibilityMap,
  AppScreenId,
  ModuleConfig,
  RoleModuleAccessMap,
  Station,
  UserProfile,
  UserRole,
} from '../types/models';
import { formatDateDDMMYYYY } from '../utils/formatting';

interface NavItem {
  id: AppScreenId;
  label: string;
  moduleKey?: keyof ModuleConfig;
  icon: React.ComponentType<{ className?: string }>;
  iconBoxClass: string;
  activeIconBoxClass: string;
}

const NAV_ITEMS: NavItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    moduleKey: 'dashboard',
    icon: LayoutDashboard,
    iconBoxClass: 'bg-indigo-500/15 text-indigo-300',
    activeIconBoxClass: 'bg-indigo-500 text-white',
  },
  {
    id: 'retail',
    label: 'Retail MS & HSD',
    moduleKey: 'retail',
    icon: Fuel,
    iconBoxClass: 'bg-amber-500/15 text-amber-300',
    activeIconBoxClass: 'bg-amber-500 text-slate-950',
  },
  {
    id: 'tankStock',
    label: 'Tank Stock & Dip',
    moduleKey: 'tankStock',
    icon: Database,
    iconBoxClass: 'bg-sky-500/15 text-sky-300',
    activeIconBoxClass: 'bg-sky-500 text-white',
  },
  {
    id: 'collections',
    label: 'Collections',
    moduleKey: 'collections',
    icon: Wallet,
    iconBoxClass: 'bg-emerald-500/15 text-emerald-300',
    activeIconBoxClass: 'bg-emerald-500 text-white',
  },
  {
    id: 'creditLedger',
    label: 'Credit Ledger',
    moduleKey: 'creditLedger',
    icon: BookOpen,
    iconBoxClass: 'bg-violet-500/15 text-violet-300',
    activeIconBoxClass: 'bg-violet-500 text-white',
  },
  {
    id: 'cashDenominations',
    label: 'Cash Denominations',
    moduleKey: 'cashDenominations',
    icon: Banknote,
    iconBoxClass: 'bg-teal-500/15 text-teal-300',
    activeIconBoxClass: 'bg-teal-500 text-white',
  },
  {
    id: 'expenses',
    label: 'Expenses',
    moduleKey: 'expenses',
    icon: Receipt,
    iconBoxClass: 'bg-rose-500/15 text-rose-300',
    activeIconBoxClass: 'bg-rose-500 text-white',
  },
  {
    id: 'dailySummary',
    label: 'Daily Summary',
    moduleKey: 'dailySummary',
    icon: ClipboardCheck,
    iconBoxClass: 'bg-blue-500/15 text-blue-300',
    activeIconBoxClass: 'bg-blue-500 text-white',
  },
  {
    id: 'lubricants',
    label: 'Lubricants',
    moduleKey: 'lubricants',
    icon: Droplets,
    iconBoxClass: 'bg-cyan-500/15 text-cyan-300',
    activeIconBoxClass: 'bg-cyan-500 text-white',
  },
  {
    id: 'reports',
    label: 'Reports & Audit',
    moduleKey: 'reports',
    icon: FileBarChart2,
    iconBoxClass: 'bg-fuchsia-500/15 text-fuchsia-300',
    activeIconBoxClass: 'bg-fuchsia-500 text-white',
  },
  {
    id: 'admin',
    label: 'Admin Panel',
    icon: ShieldCheck,
    iconBoxClass: 'bg-orange-500/15 text-orange-300',
    activeIconBoxClass: 'bg-orange-500 text-white',
  },
  {
    id: 'superAdmin',
    label: 'Super Admin',
    icon: Settings,
    iconBoxClass: 'bg-yellow-500/15 text-yellow-300',
    activeIconBoxClass: 'bg-amber-500 text-slate-950',
  },
];

const SIDEBAR_WIDTH_KEY = 'fv360_sidebar_width';
const SIDEBAR_COLLAPSED_KEY = 'fv360_sidebar_collapsed';
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 360;
const DEFAULT_SIDEBAR_WIDTH = 256;
const COLLAPSED_SIDEBAR_WIDTH = 72;

interface AppShellProps {
  activeScreen: AppScreenId;
  onSelectScreen: (screen: AppScreenId) => void;
  businessDate: string;
  onChangeBusinessDate: (date: string) => void;
  stationTimeZone?: string;
  isDayReopened?: boolean;
  modules: ModuleConfig;
  roleModuleAccess?: RoleModuleAccessMap;
  adminTabVisibility?: AdminTabVisibilityMap;
  station: Station | null;
  userProfile: UserProfile;
  effectiveRole: UserRole;
  refreshing: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activeScreen,
  onSelectScreen,
  businessDate,
  onChangeBusinessDate,
  stationTimeZone = 'Asia/Kolkata',
  isDayReopened = false,
  modules,
  roleModuleAccess,
  adminTabVisibility,
  station,
  userProfile,
  effectiveRole,
  refreshing,
  onRefresh,
  onSignOut,
  children,
}) => {
  const stationToday = getStationTodayISO(stationTimeZone);
  const isHistoricalDate = businessDate < stationToday;
  const isFutureDate = businessDate > stationToday;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  });
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return DEFAULT_SIDEBAR_WIDTH;
    const saved = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= MIN_SIDEBAR_WIDTH && saved <= MAX_SIDEBAR_WIDTH) {
      return saved;
    }
    return DEFAULT_SIDEBAR_WIDTH;
  });
  const isResizingRef = useRef(false);
  const { theme, toggleTheme } = useTheme();

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(sidebarCollapsed));
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    }
  }, [sidebarWidth]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizingRef.current) return;
      const clamped = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, e.clientX));
      setSidebarCollapsed(false);
      setSidebarWidth(clamped);
    };
    const handleMouseUp = () => {
      if (!isResizingRef.current) return;
      isResizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (!canAccessScreen(effectiveRole, item.id, roleModuleAccess, adminTabVisibility, modules)) return false;
    // Super Admin uses the Super Admin panel (avoid showing duplicate Admin tab for Super Admin, while Admin gets Admin Panel)
    if (item.id === 'admin' && effectiveRole === 'super_admin') return false;
    if (item.moduleKey && !isStationModuleEnabled(modules, item.moduleKey)) return false;
    return true;
  });

  const activeNavItem = visibleNav.find((n) => n.id === activeScreen) ?? visibleNav[0];

  const handleNavClick = (id: AppScreenId) => {
    onSelectScreen(id);
    setMobileMenuOpen(false);
  };

  const renderSidebarContent = (collapsed: boolean) => (
    <div className="flex flex-col h-full bg-slate-900 text-slate-200 select-none">
      <div className={`${collapsed ? 'px-3 py-4 justify-center' : 'px-4 py-4 justify-between'} border-b border-slate-800 flex items-center gap-2`}>
        <div className={`flex items-center gap-2.5 min-w-0 ${collapsed ? 'justify-center' : ''}`}>
          <div className="w-8 h-8 rounded-md bg-amber-500/15 border border-amber-400/30 flex items-center justify-center shrink-0">
            <Fuel className="w-4 h-4 text-amber-400" aria-hidden="true" />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="font-display text-sm font-bold text-white tracking-tight truncate">
                FuelVision 360
              </div>
              <div className="text-[11px] font-semibold text-amber-300 truncate">
                {station?.name || 'Fuel Station'}
              </div>
            </div>
          )}
        </div>
        {!collapsed && (
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title="Collapse sidebar"
            aria-label="Collapse navigation sidebar"
            className="hidden lg:inline-flex p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md shrink-0"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1 text-slate-400 hover:text-white"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {collapsed && (
        <div className="hidden lg:flex justify-center py-2 border-b border-slate-800">
          <button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            title="Expand sidebar"
            aria-label="Expand navigation sidebar"
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>
      )}

      <nav aria-label="Main navigation" className={`flex-1 ${collapsed ? 'px-2' : 'px-3'} py-4 space-y-1 overflow-y-auto`}>
        {visibleNav.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeScreen;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              title={item.label}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center ${collapsed ? 'justify-center px-2' : 'gap-2.5 px-2.5'} py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <span
                className={`w-7 h-7 rounded-md inline-flex items-center justify-center shrink-0 transition-colors ${
                  isActive ? item.activeIconBoxClass : item.iconBoxClass
                }`}
                aria-hidden="true"
              >
                <Icon className="w-3.5 h-3.5" />
              </span>
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      <div className={`${collapsed ? 'p-2' : 'p-4'} border-t border-slate-800 space-y-3`}>
        {!collapsed && (
          <div className="px-1">
            <div className="text-sm font-medium text-white truncate">{userProfile.displayName}</div>
            <div className="text-xs text-amber-300 font-medium truncate">
              {ROLE_LABELS[effectiveRole]}
            </div>
            <div className="text-[11px] text-slate-400 truncate">{userProfile.email}</div>
          </div>
        )}
        <button
          type="button"
          onClick={onSignOut}
          title="Sign Out"
          className={`w-full flex items-center justify-center ${collapsed ? 'px-2' : 'gap-2 px-3'} py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap`}
        >
          <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {!collapsed && <span>Sign Out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex">
      {/* Desktop Left Sidebar (Collapsible & Adjustable Width) */}
      <aside
        style={{ width: sidebarCollapsed ? COLLAPSED_SIDEBAR_WIDTH : sidebarWidth }}
        className="hidden lg:block shrink-0 border-r border-slate-800 sticky top-0 h-screen no-print relative transition-[width] duration-150"
      >
        {renderSidebarContent(sidebarCollapsed)}
        {/* Drag handle to resize sidebar width */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize navigation sidebar"
          title="Drag to resize sidebar (double-click to reset)"
          onMouseDown={startResize}
          onDoubleClick={() => {
            setSidebarCollapsed(false);
            setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
          }}
          className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-amber-400/50 active:bg-amber-400 transition-colors z-20"
        />
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div className="w-72 max-w-[85vw] h-full shadow-xl">{renderSidebarContent(false)}</div>
          <button
            type="button"
            aria-label="Close backdrop"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-slate-900/50"
          />
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 h-16 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg font-bold text-slate-900 truncate">
                {activeNavItem?.label || 'FuelVision 360'}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {activeScreen !== 'reports' && activeScreen !== 'superAdmin' && activeScreen !== 'admin' && (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="global-business-date"
                  className="hidden sm:inline text-xs font-medium text-slate-600 whitespace-nowrap"
                >
                  Business Date
                </label>
                <div className="relative flex items-center">
                  <Calendar
                    className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="global-business-date"
                    type="date"
                    value={businessDate}
                    onChange={(e) => {
                      if (e.target.value) onChangeBusinessDate(e.target.value);
                    }}
                    aria-label="Select business date"
                    className="pl-8 pr-2.5 py-1.5 text-xs font-num bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                  />
                </div>
                <span className="hidden xl:inline text-xs font-num text-slate-500 whitespace-nowrap">
                  ({formatDateDDMMYYYY(businessDate)})
                </span>
                {isHistoricalDate && (
                  <span
                    className={`hidden md:inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded whitespace-nowrap ${
                      isDayReopened
                        ? 'bg-amber-100 text-amber-900 border border-amber-300'
                        : 'bg-slate-100 text-slate-700 border border-slate-300'
                    }`}
                    title={
                      isDayReopened
                        ? `Historical date ${formatDateDDMMYYYY(businessDate)} has an audited reopen authorization.`
                        : `Historical date before station today (${formatDateDDMMYYYY(stationToday)} IST). Operational writes require audited reopen.`
                    }
                  >
                    {isDayReopened ? 'Reopened Historical' : 'Historical Read-Only'}
                  </span>
                )}
                {isFutureDate && (
                  <span
                    className="hidden md:inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded bg-red-100 text-red-900 border border-red-300 whitespace-nowrap"
                    title={`Future date ahead of station today (${formatDateDDMMYYYY(stationToday)} IST). Writes blocked unless future dates are explicitly enabled.`}
                  >
                    Future Date
                  </span>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Theme: ${theme === 'dark' ? 'Dark' : 'Light'} (Printing always uses white paper)`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              {theme === 'dark' ? (
                <Sun className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-slate-700" aria-hidden="true" />
              )}
              <span className="hidden md:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="Refresh Firestore data"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
};


// ===========================================================================
// Light / Dark Theme Context (Print Always White Paper)
// ===========================================================================
export type AppTheme = 'light' | 'dark';

interface ThemeContextValue {
  theme: AppTheme;
  toggleTheme: () => void;
  setTheme: (theme: AppTheme) => void;
}

const STORAGE_KEY = 'fuelvision360_theme';

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  toggleTheme: () => {},
  setTheme: () => {},
});

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<AppTheme>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // Ignore storage access errors
    }
    return 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const setTheme = useCallback((next: AppTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}

// ===========================================================================
// Screen-Scoped Toast Context & Banner
// ===========================================================================
export type ToastScope = AppScreenId | 'global';
export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ScopedToast {
  id: string;
  scope: ToastScope;
  type: ToastType;
  text: string;
  guidedError?: GuidedError;
  createdAt: number;
}

export interface ErrorGuidanceRuntimeContext {
  role?: UserRole;
  modules?: Partial<ModuleConfig> | null;
  roleModuleAccess?: RoleModuleAccessMap;
  adminTabVisibility?: AdminTabVisibilityMap;
  onNavigate?: (target: GuidedNavigationTarget) => void;
}

interface ToastContextValue {
  toastsByScope: Partial<Record<ToastScope, ScopedToast[]>>;
  runtimeContext: ErrorGuidanceRuntimeContext;
  setRuntimeContext: (ctx: ErrorGuidanceRuntimeContext) => void;
  pushToast: (
    scope: ToastScope,
    type: ToastType,
    text: string,
    extraContext?: Partial<GuidedErrorContext>
  ) => void;
  pushGuidedError: (
    scope: ToastScope,
    error: unknown,
    extraContext?: Partial<GuidedErrorContext>
  ) => GuidedError;
  dismissToast: (scope: ToastScope, id: string) => void;
  clearScope: (scope: ToastScope) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toastsByScope, setToastsByScope] = useState<Partial<Record<ToastScope, ScopedToast[]>>>({});
  const [runtimeContext, setRuntimeContextState] = useState<ErrorGuidanceRuntimeContext>({});
  const runtimeContextRef = useRef<ErrorGuidanceRuntimeContext>({});

  const setRuntimeContext = useCallback((ctx: ErrorGuidanceRuntimeContext) => {
    const prev = runtimeContextRef.current;
    if (
      prev.role === ctx.role &&
      prev.modules === ctx.modules &&
      prev.roleModuleAccess === ctx.roleModuleAccess &&
      prev.adminTabVisibility === ctx.adminTabVisibility &&
      prev.onNavigate === ctx.onNavigate
    ) {
      return;
    }
    runtimeContextRef.current = ctx;
    setRuntimeContextState(ctx);
  }, []);

  const dismissToast = useCallback((scope: ToastScope, id: string) => {
    setToastsByScope((prev) => ({
      ...prev,
      [scope]: (prev[scope] || []).filter((t) => t.id !== id),
    }));
  }, []);

  const clearScope = useCallback((scope: ToastScope) => {
    setToastsByScope((prev) => ({
      ...prev,
      [scope]: [],
    }));
  }, []);

  const pushGuidedError = useCallback(
    (scope: ToastScope, error: unknown, extraContext?: Partial<GuidedErrorContext>): GuidedError => {
      const rt = runtimeContextRef.current;
      const guided = resolveGuidedError(error, {
        role: rt.role,
        screen: scope,
        modules: rt.modules,
        roleModuleAccess: rt.roleModuleAccess,
        adminTabVisibility: rt.adminTabVisibility,
        ...extraContext,
      });
      const id = `toast_${scope}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const toast: ScopedToast = {
        id,
        scope,
        type: 'error',
        text: `${guided.title}: ${guided.problem}`,
        guidedError: guided,
        createdAt: Date.now(),
      };
      recordSystemError({
        screen: scope,
        operation: extraContext?.operation || guided.code,
        message: `[${guided.refId}] ${guided.title} — ${guided.problem}`,
        severity: guided.severity === 'critical' ? 'critical' : guided.severity === 'warning' ? 'warning' : 'error',
        actorRole: rt.role,
      });
      setToastsByScope((prev) => ({
        ...prev,
        [scope]: [toast, ...(prev[scope] || [])].slice(0, 3),
      }));
      return guided;
    },
    []
  );

  const pushToast = useCallback(
    (
      scope: ToastScope,
      type: ToastType,
      text: string,
      extraContext?: Partial<GuidedErrorContext>
    ) => {
      if (type === 'error') {
        pushGuidedError(scope, text, extraContext);
        return;
      }
      const id = `toast_${scope}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const toast: ScopedToast = {
        id,
        scope,
        type,
        text,
        createdAt: Date.now(),
      };
      setToastsByScope((prev) => ({
        ...prev,
        [scope]: [toast, ...(prev[scope] || [])].slice(0, 3),
      }));
    },
    [pushGuidedError]
  );

  const value = useMemo(
    () => ({
      toastsByScope,
      runtimeContext,
      setRuntimeContext,
      pushToast,
      pushGuidedError,
      dismissToast,
      clearScope,
    }),
    [toastsByScope, runtimeContext, setRuntimeContext, pushToast, pushGuidedError, dismissToast, clearScope]
  );

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
};

export function useRegisterErrorGuidanceContext(ctx: ErrorGuidanceRuntimeContext): void {
  const toastCtx = useContext(ToastContext);
  const setRuntimeContext = toastCtx?.setRuntimeContext;
  const { role, modules, roleModuleAccess, adminTabVisibility, onNavigate } = ctx;
  useEffect(() => {
    if (!setRuntimeContext) return;
    setRuntimeContext({
      role,
      modules,
      roleModuleAccess,
      adminTabVisibility,
      onNavigate,
    });
  }, [setRuntimeContext, role, modules, roleModuleAccess, adminTabVisibility, onNavigate]);
}

/**
 * Screen-isolated toast hook.
 * Toasts emitted on one screen NEVER leak onto another screen.
 */
export function useScreenToast(scope: ToastScope) {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useScreenToast must be used within ToastProvider');
  }
  const toasts = ctx.toastsByScope[scope] || [];
  const notify = useCallback(
    (type: ToastType, text: string, extraContext?: Partial<GuidedErrorContext>) =>
      ctx.pushToast(scope, type, text, extraContext),
    [ctx, scope]
  );
  const notifyError = useCallback(
    (error: unknown, extraContext?: Partial<GuidedErrorContext>) =>
      ctx.pushGuidedError(scope, error, extraContext),
    [ctx, scope]
  );
  const dismiss = useCallback(
    (id: string) => ctx.dismissToast(scope, id),
    [ctx, scope]
  );
  const clear = useCallback(() => ctx.clearScope(scope), [ctx, scope]);

  return { toasts, notify, notifyError, dismiss, clear };
}

interface ScreenToastBarProps {
  toasts: ScopedToast[];
  onDismiss: (id: string) => void;
}

export const ScreenToastBar: React.FC<ScreenToastBarProps> = ({ toasts, onDismiss }) => {
  const ctx = useContext(ToastContext);
  if (toasts.length === 0) return null;

  return (
    <div className="space-y-2.5 no-print" aria-live="polite">
      {toasts.map((toast) => {
        if (toast.type === 'error' && toast.guidedError) {
          return (
            <GuidedErrorAlert
              key={toast.id}
              error={toast.guidedError}
              viewerRole={ctx?.runtimeContext.role}
              onNavigate={ctx?.runtimeContext.onNavigate}
              onDismiss={() => onDismiss(toast.id)}
            />
          );
        }

        const styles =
          toast.type === 'success'
            ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100'
            : toast.type === 'error'
            ? 'bg-red-50 dark:bg-red-950/60 border-red-200 dark:border-red-800 text-red-800 dark:text-red-100'
            : toast.type === 'warning'
            ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100'
            : 'bg-sky-50 dark:bg-sky-950/60 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-100';

        const Icon =
          toast.type === 'success'
            ? CheckCircle2
            : toast.type === 'error'
            ? AlertCircle
            : toast.type === 'warning'
            ? AlertTriangle
            : Info;

        return (
          <div
            key={toast.id}
            role="status"
            className={`p-3.5 rounded-md border flex items-start justify-between gap-3 text-sm ${styles}`}
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span className="leading-relaxed">{toast.text}</span>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="p-0.5 opacity-70 hover:opacity-100 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
