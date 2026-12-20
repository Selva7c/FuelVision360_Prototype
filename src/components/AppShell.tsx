import React, { useState } from 'react';
import {
  Banknote,
  Calendar,
  ClipboardCheck,
  FileBarChart2,
  Fuel,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  Settings,
  Wallet,
  X,
} from 'lucide-react';
import type { AppScreenId, ModuleConfig, Station, UserProfile } from '../types/models';
import { formatDateDDMMYYYY } from '../utils/formatting';

interface NavItem {
  id: AppScreenId;
  label: string;
  moduleKey?: keyof ModuleConfig;
  superAdminOnly?: boolean;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', moduleKey: 'dashboard', icon: LayoutDashboard },
  { id: 'retail', label: 'Retail MS & HSD', moduleKey: 'retail', icon: Fuel },
  { id: 'collections', label: 'Collections', moduleKey: 'collections', icon: Wallet },
  { id: 'cashDenominations', label: 'Cash Denominations', moduleKey: 'cashDenominations', icon: Banknote },
  { id: 'expenses', label: 'Expenses', moduleKey: 'expenses', icon: Receipt },
  { id: 'dailySummary', label: 'Daily Summary', moduleKey: 'dailySummary', icon: ClipboardCheck },
  { id: 'reports', label: 'Reports & Audit', moduleKey: 'reports', icon: FileBarChart2 },
  { id: 'superAdmin', label: 'Super Admin', superAdminOnly: true, icon: Settings },
];

interface AppShellProps {
  activeScreen: AppScreenId;
  onSelectScreen: (screen: AppScreenId) => void;
  businessDate: string;
  onChangeBusinessDate: (date: string) => void;
  modules: ModuleConfig;
  station: Station | null;
  userProfile: UserProfile;
  isSuperAdmin: boolean;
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
  modules,
  station,
  userProfile,
  isSuperAdmin,
  refreshing,
  onRefresh,
  onSignOut,
  children,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (item.superAdminOnly && !isSuperAdmin) return false;
    if (item.moduleKey && !modules[item.moduleKey]) return false;
    return true;
  });

  const activeNavItem = visibleNav.find((n) => n.id === activeScreen) ?? visibleNav[0];

  const handleNavClick = (id: AppScreenId) => {
    onSelectScreen(id);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-slate-900 text-slate-200">
      <div className="px-5 py-5 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-md bg-amber-500/15 border border-amber-400/30 flex items-center justify-center shrink-0">
            <Fuel className="w-4 h-4 text-amber-400" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="font-display text-sm font-bold text-white tracking-tight truncate">
              FuelVision 360
            </div>
            <div className="text-xs text-slate-400 truncate">
              {station?.name || 'Station Not Initialized'}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1 text-slate-400 hover:text-white"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Main navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {visibleNav.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeScreen;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-300 hover:bg-slate-800/60 hover:text-white'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-amber-400' : 'text-slate-400'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-800 space-y-3">
        <div className="px-1">
          <div className="text-sm font-medium text-white truncate">{userProfile.displayName}</div>
          <div className="text-xs text-slate-400 truncate">
            {isSuperAdmin ? 'Super Admin' : 'Operator'} · {userProfile.email}
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-800 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-72 max-w-[85vw] h-full shadow-xl">{sidebarContent}</div>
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
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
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

          <div className="flex items-center gap-3 shrink-0">
            {activeScreen !== 'reports' && activeScreen !== 'superAdmin' && (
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
              </div>
            )}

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
