import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  IndianRupee,
  Loader2,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import { parseFriendlyError, usingFirebaseEmulators } from '../firebase';
import { saveCloudFunctionsSetting } from '../services/firestoreService';
import type { StationConfig, UserProfile, UserRole } from '../types/models';
import { resolveCloudFunctionsEnabled } from '../utils/calculations';

interface CloudFunctionsPanelProps {
  stationId: string;
  config: StationConfig | null;
  userProfile: UserProfile;
  effectiveRole: UserRole;
  onDataChanged: () => Promise<void>;
  notify: (type: 'success' | 'error' | 'info' | 'warning', message: string) => void;
}

const PROTECTED_OPERATIONS = [
  'Turning station modules ON or OFF (H. Modules)',
  'Assigning or updating staff roles & active access',
  'Approving or locking retail fuel shift entries',
  'Settling digital UPI, Card & Bank UTR payments',
  'Closing, verifying, or reopening a business day',
  'Posting Credit Ledger customer settlements',
] as const;

const LATER_SETUP_STEPS = [
  {
    step: 1,
    title: 'Open Firebase Console',
    detail: 'Sign in to console.firebase.google.com and open your project (master-woodland-ww2pc).',
  },
  {
    step: 2,
    title: 'Upgrade to Blaze & Set a Budget Alert',
    detail: 'Switch from Spark (Free) to Blaze (Pay-as-you-go) and set a small monthly budget alert for peace of mind.',
  },
  {
    step: 3,
    title: 'Open the Project on Your Computer',
    detail: 'Sync this app to GitHub or download the project folder (which already includes the ready-made functions/ code).',
  },
  {
    step: 4,
    title: 'Deploy Functions Once',
    detail: 'Run firebase login followed by firebase deploy --only functions in the project terminal (takes ~5 minutes).',
  },
  {
    step: 5,
    title: 'Flip the Switch ON Above',
    detail: 'Come back here and turn Cloud Functions ON. Your app refreshes automatically with zero data loss.',
  },
] as const;

export const CloudFunctionsPanel: React.FC<CloudFunctionsPanelProps> = ({
  stationId,
  config,
  userProfile,
  effectiveRole,
  onDataChanged,
  notify,
}) => {
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const enabled = resolveCloudFunctionsEnabled(config, usingFirebaseEmulators);
  const isUnsetInFirestore = config?.cloudFunctionsEnabled === undefined;

  const handleToggle = async (nextEnabled: boolean) => {
    if (inFlightRef.current || effectiveRole !== 'super_admin') return;
    inFlightRef.current = true;
    setSaving(true);
    setStatusMessage(null);
    setErrorMessage(null);

    try {
      await saveCloudFunctionsSetting({
        stationId,
        enabled: nextEnabled,
        actorUid: userProfile.uid,
        actorName: userProfile.displayName,
        actorRole: effectiveRole,
        reason: nextEnabled
          ? 'Super Admin enabled Firebase Cloud Functions backend mode'
          : 'Super Admin switched to Option A (Firestore Security Rules mode)',
      });

      setRefreshing(true);
      await onDataChanged();

      const msg = nextEnabled
        ? 'Cloud Functions is now ENABLED and the station has been refreshed automatically.'
        : 'Cloud Functions is now DISABLED (Option A — Firestore Security Rules active) and the station has been refreshed automatically.';
      setStatusMessage(msg);
      notify('success', msg);
    } catch (err) {
      const friendly = parseFriendlyError(err);
      setErrorMessage(friendly);
      notify('error', friendly);
    } finally {
      setSaving(false);
      setRefreshing(false);
      inFlightRef.current = false;
    }
  };

  const handleManualRefresh = async () => {
    if (refreshing || saving) return;
    setRefreshing(true);
    setErrorMessage(null);
    try {
      await onDataChanged();
      notify('info', 'Station configuration and live backend mode refreshed.');
    } catch (err) {
      const friendly = parseFriendlyError(err);
      setErrorMessage(friendly);
      notify('error', friendly);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="cloud-functions-panel">
      {/* Primary Control Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-sky-100 dark:bg-sky-950/80 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
              <Cloud className="w-6 h-6" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
                Cloud Functions &amp; Backend Mode
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 max-w-2xl leading-relaxed">
                Super Admin Only · Choose how FuelVision 360 runs its 6 protected station actions. Turning this switch ON or OFF saves immediately and refreshes the app automatically.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving || refreshing}
            onClick={() => void handleManualRefresh()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors disabled:opacity-50 self-start"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh Station
          </button>
        </div>

        {/* Toggle Switch Row */}
        <div className="rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {enabled
                ? 'Firebase Cloud Functions: ENABLED'
                : 'Option A — Built-In Firestore Security Rules: ACTIVE'}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {enabled
                ? 'Protected actions are routed to your deployed Firebase Cloud Functions (region us-central1).'
                : 'Cloud Functions are turned OFF. All 6 protected actions run directly and securely on Google Firestore Rules — ready for AI Studio and published apps at ₹0 cost.'}
            </p>
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 pt-1">
              <span>Mode: {enabled ? 'Cloud Functions (us-central1)' : 'Option A (Firestore Rules)'}</span>
              <span className="mx-2 text-slate-300 dark:text-slate-600">·</span>
              <span>Environment: {usingFirebaseEmulators ? 'Local Emulator' : 'Live / AI Studio'}</span>
              <span className="mx-2 text-slate-300 dark:text-slate-600">·</span>
              <span>Auto-Refresh: Enabled</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span
              className={`text-xs font-bold tracking-wide ${
                enabled
                  ? 'text-sky-700 dark:text-sky-300'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {saving ? 'SAVING...' : enabled ? 'ON' : 'OFF (OPTION A)'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Enable Firebase Cloud Functions"
              data-testid="cloud-functions-toggle-switch"
              disabled={saving}
              onClick={() => void handleToggle(!enabled)}
              className={`relative inline-flex h-7 w-13 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-sky-500 focus:ring-offset-2 dark:focus:ring-offset-slate-900 disabled:opacity-60 ${
                enabled
                  ? 'bg-sky-600 dark:bg-sky-500'
                  : 'bg-slate-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`inline-flex h-5 w-5 transform items-center justify-center rounded-full bg-white shadow-sm transition-transform ${
                  enabled ? 'translate-x-7' : 'translate-x-1'
                }`}
              >
                {saving && <Loader2 className="w-3 h-3 text-slate-600 animate-spin" aria-hidden="true" />}
              </span>
            </button>
          </div>
        </div>

        {/* Helpful contextual notices */}
        {enabled && !usingFirebaseEmulators && (
          <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-amber-900 dark:text-amber-100 text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <div className="leading-relaxed">
              <strong className="font-semibold">Cloud Functions mode is ON.</strong> Only keep this ON if you have already deployed the <code className="font-mono text-[11px]">functions/</code> folder on Firebase Blaze. If you see an unavailable error, simply flip the switch back to <strong>OFF</strong> here anytime — you will never be locked out.
            </div>
          </div>
        )}

        {!enabled && isUnsetInFirestore && !usingFirebaseEmulators && (
          <div className="p-3.5 rounded-lg bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/80 text-sky-900 dark:text-sky-100 text-xs flex flex-wrap items-center justify-between gap-3">
            <div className="leading-relaxed">
              <strong className="font-semibold">Option A is active by default</strong> on this app. You can keep using all screens right away, or click below to permanently save Option A in your station settings.
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleToggle(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 dark:bg-sky-600 dark:hover:bg-sky-500 rounded-md transition-colors disabled:opacity-60"
            >
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              Confirm Option A Default
            </button>
          </div>
        )}

        {statusMessage && (
          <div
            role="status"
            data-testid="cloud-functions-status"
            className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100 text-xs flex items-start justify-between gap-2.5"
          >
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span className="font-medium leading-relaxed">{statusMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              aria-label="Dismiss status message"
              className="p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="cloud-functions-error"
            className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-100 text-xs flex items-start justify-between gap-2.5"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
              <span className="font-medium leading-relaxed">{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              aria-label="Dismiss error message"
              className="p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* 6 Plain-Language Visual Explanation Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Card 1: What Is a Cloud Function? */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-100 dark:bg-sky-950/80 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              1. What Is a Cloud Function?
            </h3>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            A <strong>Cloud Function</strong> is a small, private helper program that runs on <strong>Google&rsquo;s secure servers</strong> instead of on your phone or computer.
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Think of it like a <strong>bank teller behind glass</strong>: when someone submits a sensitive fuel-station change, the helper checks who they are, verifies the numbers, saves the record, and writes a tamper-proof audit entry — all safely inside Google&rsquo;s cloud.
          </p>
        </section>

        {/* Card 2: Why Was It Added in This App? */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              2. Why Was It Built Into FuelVision 360?
            </h3>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Fuel stations handle real cash, digital payments, and stock accounts. Cloud Functions were added as an extra server-side security gate for <strong>6 sensitive actions</strong>:
          </p>
          <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
            {PROTECTED_OPERATIONS.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>

        {/* Card 3: The Error You Faced & How Option A Fixed It */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              3. What Error You Faced &amp; How Option A Fixed It
            </h3>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Earlier, clicking Save showed <strong>&ldquo;Backend Service (Cloud Function) Is Unavailable&rdquo;</strong> (<code className="font-mono text-[11px]">functions/internal</code>).
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <strong>Why it happened:</strong> Google AI Studio publishes your app screens, database, and Firestore Security Rules automatically — so those work right away — but it does <em>not</em> publish Firebase Cloud Functions automatically.
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <strong>How Option A fixed it:</strong> When this switch is <strong>OFF</strong>, all 6 sensitive actions run directly through <strong>Google&rsquo;s Firestore Security Rules</strong> on the server. Role locks, station isolation, and audit logs stay strictly enforced, and the app works smoothly both in AI Studio and after publishing.
          </p>
        </section>

        {/* Card 4: Advantages & When to Turn It On */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
              <Server className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              4. Advantages &amp; When to Turn It On
            </h3>
          </div>
          <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Keep OFF (Option A) — Best for Today
              </div>
              <p className="mt-0.5">
                Perfect for daily station sales, shifts, tank dips, expenses, credit ledger, and reports. Works immediately with zero extra setup and zero monthly server bill.
              </p>
            </div>
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Turn ON Later — For Automated Extras
              </div>
              <p className="mt-0.5">
                Switch ON later if you want automatic WhatsApp / SMS / Email alerts (low fuel tank or daily closing summaries), scheduled nightly backups, Tally / ERP / bank sync, or instant cross-device sign-out when deactivating a staff member.
              </p>
            </div>
          </div>
        </section>

        {/* Card 5: Pricing — Will I Be Charged? */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-100 dark:bg-teal-950/80 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
              <IndianRupee className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              5. Will I Be Charged?
            </h3>
          </div>
          <div className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <div>
              <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                With Switch OFF (Option A — Free Spark Plan): ₹0 / $0
              </div>
              <p className="mt-0.5">
                Completely free within Firebase&rsquo;s generous Spark free tier. No credit card or billing setup is needed.
              </p>
            </div>
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                With Switch ON (Blaze Pay-as-You-Go Plan): 2,000,000 Free Calls / Month
              </div>
              <p className="mt-0.5">
                Firebase requires a billing card on Blaze to deploy Cloud Functions, but the first <strong>2 million calls per month are free</strong>. A single petrol pump typically uses only a few thousand calls a month (usually ₹0), and setting a ₹100 / $1 budget alert protects you from unexpected charges.
              </p>
            </div>
          </div>
        </section>

        {/* Card 6: How to Set Up Cloud Functions Later */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-950/80 text-violet-700 dark:text-violet-300 flex items-center justify-center shrink-0">
              <Rocket className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
              6. How to Set Up Cloud Functions Later (5 Simple Steps)
            </h3>
          </div>
          <ol className="space-y-2 text-xs text-slate-700 dark:text-slate-300">
            {LATER_SETUP_STEPS.map((s) => (
              <li key={s.step} className="flex items-start gap-2.5">
                <span className="w-5 h-5 rounded-full bg-violet-100 dark:bg-violet-950/80 text-violet-800 dark:text-violet-300 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                  {s.step}
                </span>
                <div className="leading-relaxed">
                  <strong className="text-slate-900 dark:text-slate-100">{s.title}:</strong> {s.detail}
                </div>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
};
