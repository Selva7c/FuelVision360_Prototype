import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Info,
  MapPin,
  RotateCcw,
  ShieldAlert,
  UserCheck,
  X,
} from 'lucide-react';
import type { UserRole } from '../types/models';
import type { GuidedError, GuidedNavigationTarget } from '../utils/errorCatalog';

interface GuidedErrorAlertProps {
  error: GuidedError;
  variant?: 'card' | 'inline';
  viewerRole?: UserRole;
  onNavigate?: (target: GuidedNavigationTarget) => void;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}

const SEVERITY_STYLES = {
  critical: {
    container:
      'bg-red-50 dark:bg-red-950/50 border-red-300 dark:border-red-800 text-red-950 dark:text-red-100',
    iconBg: 'bg-red-100 dark:bg-red-900/70 text-red-700 dark:text-red-300',
    refBadge: 'bg-red-100/90 dark:bg-red-900/60 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800',
    cta: 'bg-red-700 hover:bg-red-800 text-white',
    stepNum: 'bg-red-200/80 dark:bg-red-900 text-red-900 dark:text-red-100',
  },
  error: {
    container:
      'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-100',
    iconBg: 'bg-rose-100 dark:bg-rose-900/70 text-rose-700 dark:text-rose-300',
    refBadge: 'bg-rose-100/90 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800',
    cta: 'bg-slate-900 dark:bg-rose-700 hover:bg-slate-800 dark:hover:bg-rose-600 text-white',
    stepNum: 'bg-rose-200/80 dark:bg-rose-900 text-rose-900 dark:text-rose-100',
  },
  warning: {
    container:
      'bg-amber-50 dark:bg-amber-950/45 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-100',
    iconBg: 'bg-amber-100 dark:bg-amber-900/70 text-amber-700 dark:text-amber-300',
    refBadge: 'bg-amber-100/90 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-800',
    cta: 'bg-slate-900 dark:bg-amber-600 hover:bg-slate-800 dark:hover:bg-amber-500 text-white',
    stepNum: 'bg-amber-200/80 dark:bg-amber-900 text-amber-950 dark:text-amber-100',
  },
  info: {
    container:
      'bg-sky-50 dark:bg-sky-950/45 border-sky-300 dark:border-sky-800 text-sky-950 dark:text-sky-100',
    iconBg: 'bg-sky-100 dark:bg-sky-900/70 text-sky-700 dark:text-sky-300',
    refBadge: 'bg-sky-100/90 dark:bg-sky-900/60 text-sky-900 dark:text-sky-200 border-sky-200 dark:border-sky-800',
    cta: 'bg-sky-700 hover:bg-sky-800 text-white',
    stepNum: 'bg-sky-200/80 dark:bg-sky-900 text-sky-950 dark:text-sky-100',
  },
} as const;

export const GuidedErrorAlert: React.FC<GuidedErrorAlertProps> = ({
  error,
  variant = 'card',
  viewerRole,
  onNavigate,
  onRetry,
  onDismiss,
  className = '',
}) => {
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const style = SEVERITY_STYLES[error.severity] || SEVERITY_STYLES.error;
  const isAdminViewer = viewerRole === 'admin' || viewerRole === 'super_admin';

  const Icon =
    error.severity === 'critical'
      ? ShieldAlert
      : error.severity === 'error'
      ? AlertCircle
      : error.severity === 'warning'
      ? AlertTriangle
      : Info;

  if (variant === 'inline') {
    return (
      <div
        role="alert"
        data-testid="guided-error-inline"
        data-error-code={error.code}
        className={`rounded-lg border p-3 text-xs ${style.container} ${className}`}
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-start gap-2 min-w-0">
            <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1 min-w-0">
              <div className="font-semibold leading-snug">{error.title}</div>
              <p className="leading-relaxed opacity-90">{error.problem}</p>
              {error.steps.length > 0 && (
                <p className="opacity-85">
                  <strong className="font-semibold">Next step:</strong> {error.steps[0]}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {error.navigationTarget && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate(error.navigationTarget!)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold whitespace-nowrap transition-colors ${style.cta}`}
              >
                <span>{error.navigationTarget.label}</span>
                <ArrowRight className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss alert"
                className="p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="guided-error-alert"
      data-error-code={error.code}
      className={`rounded-xl border p-4 shadow-xs no-print ${style.container} ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${style.iconBg}`}>
            <Icon className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-sm font-bold leading-snug">{error.title}</h3>
              <span
                className={`inline-flex items-center px-2 py-0.5 text-[10px] font-mono font-semibold rounded border ${style.refBadge}`}
              >
                Ref: {error.refId}
              </span>
            </div>
            <p className="text-xs leading-relaxed font-medium">{error.problem}</p>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error guidance"
            className="p-1 opacity-70 hover:opacity-100 rounded shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Reason & Operational Impact */}
      <div className="mt-3 ml-0 sm:ml-12 grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
        <div className="rounded-lg bg-white/70 dark:bg-slate-900/50 border border-current/10 px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider font-bold opacity-70">Why this happened</div>
          <p className="mt-0.5 leading-relaxed">{error.reason}</p>
        </div>
        <div className="rounded-lg bg-white/70 dark:bg-slate-900/50 border border-current/10 px-3 py-2">
          <div className="text-[10px] uppercase tracking-wider font-bold opacity-70">Operational impact</div>
          <p className="mt-0.5 leading-relaxed">{error.impact}</p>
        </div>
      </div>

      {/* Numbered How to Fix Steps */}
      {error.steps.length > 0 && (
        <div className="mt-3 ml-0 sm:ml-12 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-current/10 px-3.5 py-2.5">
          <div className="text-[10px] uppercase tracking-wider font-bold opacity-75 mb-1.5">
            How to fix
          </div>
          <ol className="space-y-1.5 text-xs">
            {error.steps.map((step, idx) => (
              <li key={idx} className="flex items-start gap-2 leading-relaxed">
                <span
                  className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[10px] font-bold font-num shrink-0 mt-0.5 ${style.stepNum}`}
                >
                  {idx + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Footer: Where to fix, Required Role, and Action Buttons */}
      <div className="mt-3 ml-0 sm:ml-12 flex flex-wrap items-center justify-between gap-2.5 pt-2.5 border-t border-current/10 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 opacity-85">
          <span className="inline-flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              <strong>Where:</strong> {error.whereToFix}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <UserCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              <strong>Required Role:</strong> {error.requiredRole}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-white/90 dark:bg-slate-900 border border-current/20 hover:bg-white dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Retry
            </button>
          )}
          {error.navigationTarget && onNavigate && (
            <button
              type="button"
              data-testid="guided-error-nav-btn"
              onClick={() => onNavigate(error.navigationTarget!)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${style.cta}`}
            >
              <span>{error.navigationTarget.label}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          {isAdminViewer && (
            <button
              type="button"
              onClick={() => setShowDiagnostics((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium opacity-75 hover:opacity-100 rounded"
            >
              <span>Diagnostics</span>
              {showDiagnostics ? (
                <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Safe Sanitized Diagnostic Summary (Admin / Super Admin Only) */}
      {isAdminViewer && showDiagnostics && (
        <div
          data-testid="guided-error-diagnostics"
          className="mt-2.5 ml-0 sm:ml-12 p-2.5 rounded-md bg-slate-900/90 text-slate-100 font-mono text-[11px] leading-relaxed break-words"
        >
          <div>
            <strong>Error Code:</strong> {error.code} · <strong>Reference:</strong> {error.refId}
          </div>
          <div className="mt-0.5 text-slate-300">{error.diagnosticSummary}</div>
        </div>
      )}
    </div>
  );
};
