import React, { useState } from 'react';
import { BarChart3 } from 'lucide-react';
import heroStationImg from '../assets/images/hero_petrol_station_1798024281214.jpg';
import visualTanksImg from '../assets/images/visual_fuel_tanks_1798024281899.jpg';
import visualLubesImg from '../assets/images/visual_lubricants_display_1798024282195.jpg';
import visualAuditImg from '../assets/images/visual_financial_audit_1798024282045.jpg';

export const VISUAL_ASSETS = {
  station: heroStationImg,
  tanks: visualTanksImg,
  lubricants: visualLubesImg,
  audit: visualAuditImg,
} as const;

export type VisualTone =
  | 'indigo'
  | 'amber'
  | 'emerald'
  | 'sky'
  | 'violet'
  | 'rose'
  | 'teal'
  | 'cyan'
  | 'orange'
  | 'fuchsia'
  | 'blue'
  | 'slate';

const ICON_TONE_CLASSES: Record<VisualTone, string> = {
  indigo: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300',
  amber: 'bg-amber-100 text-amber-700 dark:bg-amber-950/80 dark:text-amber-300',
  emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300',
  sky: 'bg-sky-100 text-sky-700 dark:bg-sky-950/80 dark:text-sky-300',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-950/80 dark:text-violet-300',
  rose: 'bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-300',
  teal: 'bg-teal-100 text-teal-700 dark:bg-teal-950/80 dark:text-teal-300',
  cyan: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-950/80 dark:text-cyan-300',
  orange: 'bg-orange-100 text-orange-700 dark:bg-orange-950/80 dark:text-orange-300',
  fuchsia: 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950/80 dark:text-fuchsia-300',
  blue: 'bg-blue-100 text-blue-700 dark:bg-blue-950/80 dark:text-blue-300',
  slate: 'bg-slate-200/80 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
};

const HERO_ICON_TONE_CLASSES: Record<VisualTone, string> = {
  indigo: 'bg-indigo-500/25 text-indigo-200 border border-indigo-400/35',
  amber: 'bg-amber-500/25 text-amber-200 border border-amber-400/35',
  emerald: 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/35',
  sky: 'bg-sky-500/25 text-sky-200 border border-sky-400/35',
  violet: 'bg-violet-500/25 text-violet-200 border border-violet-400/35',
  rose: 'bg-rose-500/25 text-rose-200 border border-rose-400/35',
  teal: 'bg-teal-500/25 text-teal-200 border border-teal-400/35',
  cyan: 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/35',
  orange: 'bg-orange-500/25 text-orange-200 border border-orange-400/35',
  fuchsia: 'bg-fuchsia-500/25 text-fuchsia-200 border border-fuchsia-400/35',
  blue: 'bg-blue-500/25 text-blue-200 border border-blue-400/35',
  slate: 'bg-white/15 text-slate-100 border border-white/25',
};

const HERO_FALLBACK_GRADIENTS: Record<VisualTone, string> = {
  indigo: 'from-slate-950 via-indigo-950 to-slate-900',
  amber: 'from-slate-950 via-amber-950 to-slate-900',
  emerald: 'from-slate-950 via-emerald-950 to-slate-900',
  sky: 'from-slate-950 via-sky-950 to-slate-900',
  violet: 'from-slate-950 via-violet-950 to-slate-900',
  rose: 'from-slate-950 via-rose-950 to-slate-900',
  teal: 'from-slate-950 via-teal-950 to-slate-900',
  cyan: 'from-slate-950 via-cyan-950 to-slate-900',
  orange: 'from-slate-950 via-orange-950 to-slate-900',
  fuchsia: 'from-slate-950 via-fuchsia-950 to-slate-900',
  blue: 'from-slate-950 via-blue-950 to-slate-900',
  slate: 'from-slate-950 via-slate-900 to-slate-800',
};

export const CHART_PALETTE = [
  '#0284c7', // sky-600
  '#10b981', // emerald-500
  '#f59e0b', // amber-500
  '#8b5cf6', // violet-500
  '#ec4899', // pink-500
  '#14b8a6', // teal-500
  '#f97316', // orange-500
  '#6366f1', // indigo-500
] as const;

export const IconBadge: React.FC<{
  icon: React.ComponentType<{ className?: string }>;
  tone: VisualTone;
  size?: 'sm' | 'md' | 'lg';
}> = ({ icon: Icon, tone, size = 'md' }) => {
  const sizeClass =
    size === 'sm'
      ? 'w-7 h-7 rounded-lg'
      : size === 'lg'
        ? 'w-11 h-11 rounded-xl'
        : 'w-9 h-9 rounded-lg';
  const iconSize = size === 'sm' ? 'w-3.5 h-3.5' : size === 'lg' ? 'w-5 h-5' : 'w-4 h-4';
  return (
    <span
      className={`${sizeClass} ${ICON_TONE_CLASSES[tone]} inline-flex items-center justify-center shrink-0`}
      aria-hidden="true"
    >
      <Icon className={iconSize} />
    </span>
  );
};

interface ScreenHeroBannerProps {
  title: string;
  subtitle?: React.ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  tone: VisualTone;
  image?: keyof typeof VISUAL_ASSETS;
  imageAlt?: string;
  actions?: React.ReactNode;
}

export const ScreenHeroBanner: React.FC<ScreenHeroBannerProps> = ({
  title,
  subtitle,
  icon: Icon,
  tone,
  image,
  imageAlt,
  actions,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const src = image ? VISUAL_ASSETS[image] : null;

  return (
    <div
      className={`relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-gradient-to-r ${HERO_FALLBACK_GRADIENTS[tone]} text-white`}
    >
      {src && !imgFailed && (
        <img
          src={src}
          alt={imageAlt || title}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="absolute inset-0 w-full h-full object-cover opacity-35 pointer-events-none select-none"
        />
      )}
      <div
        className="absolute inset-0 bg-gradient-to-r from-slate-950/90 via-slate-900/75 to-slate-900/50 pointer-events-none"
        aria-hidden="true"
      />
      <div className="relative z-10 px-5 py-5 sm:px-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <span
            className={`w-11 h-11 rounded-xl ${HERO_ICON_TONE_CLASSES[tone]} inline-flex items-center justify-center shrink-0 mt-0.5`}
            aria-hidden="true"
          >
            <Icon className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-base sm:text-lg font-bold text-white tracking-tight text-balance">
              {title}
            </h2>
            {subtitle && (
              <div className="mt-1 text-xs text-slate-200/90 leading-relaxed">{subtitle}</div>
            )}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
      </div>
    </div>
  );
};

interface ColorfulStatCardProps {
  label: string;
  value: React.ReactNode;
  subtext?: React.ReactNode;
  icon: React.ComponentType<{ className?: string }>;
  tone: VisualTone;
  valueClassName?: string;
}

export const ColorfulStatCard: React.FC<ColorfulStatCardProps> = ({
  label,
  value,
  subtext,
  icon,
  tone,
  valueClassName,
}) => (
  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-start justify-between gap-3">
    <div className="min-w-0">
      <div className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">{label}</div>
      <div
        className={`mt-1.5 font-num text-xl font-bold tracking-tight tabular-nums ${
          valueClassName || 'text-slate-900 dark:text-slate-100'
        }`}
      >
        {value}
      </div>
      {subtext && (
        <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
          {subtext}
        </div>
      )}
    </div>
    <IconBadge icon={icon} tone={tone} size="md" />
  </div>
);

interface ChartCardProps {
  title: string;
  subtitle?: string;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: VisualTone;
  empty?: boolean;
  emptyMessage?: string;
  heightClass?: string;
  children: React.ReactNode;
}

export const ChartCard: React.FC<ChartCardProps> = ({
  title,
  subtitle,
  icon = BarChart3,
  tone = 'indigo',
  empty = false,
  emptyMessage = 'No recorded data yet for this period.',
  heightClass = 'h-60',
  children,
}) => (
  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col">
    <div className="flex items-start justify-between gap-3 mb-4">
      <div className="flex items-center gap-2.5 min-w-0">
        <IconBadge icon={icon} tone={tone} size="sm" />
        <div className="min-w-0">
          <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
            {title}
          </h3>
          {subtitle && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{subtitle}</p>
          )}
        </div>
      </div>
    </div>
    {empty ? (
      <div
        className={`${heightClass} rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-dashed border-slate-200 dark:border-slate-800 flex flex-col items-center justify-center text-center px-4`}
      >
        <IconBadge icon={icon} tone={tone} size="md" />
        <p className="mt-2.5 text-xs font-medium text-slate-600 dark:text-slate-400 max-w-xs">
          {emptyMessage}
        </p>
      </div>
    ) : (
      <div className={`${heightClass} w-full`}>{children}</div>
    )}
  </div>
);
