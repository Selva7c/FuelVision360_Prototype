import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
  type User,
} from 'firebase/auth';
import { AlertCircle, CheckCircle2, Fuel, Mail, Moon, ShieldCheck, Sun } from 'lucide-react';
import {
  auth,
  firebaseProjectId,
  isFirebaseConfigured,
} from '../firebase';
import { resolveGuidedError, type GuidedError } from '../utils/errorCatalog';
import { GuidedErrorAlert } from './GuidedErrorAlert';
import { useTheme } from './AppShell';
import { VISUAL_ASSETS } from './ScreenVisuals';

interface LoginScreenProps {
  unverifiedUser: User | null;
  onReloadAuthUser: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  unverifiedUser,
  onReloadAuthUser,
  onSignOut,
}) => {
  const { theme, toggleTheme } = useTheme();
  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [guidedAuthError, setGuidedAuthError] = useState<GuidedError | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [showEmailConsoleGuide, setShowEmailConsoleGuide] = useState(false);
  const [showDomainConsoleGuide, setShowDomainConsoleGuide] = useState(false);

  const setAuthError = (err: unknown, fallbackMessage?: string) => {
    const resolved = resolveGuidedError(fallbackMessage || err, {
      screen: 'login',
      operation: 'firebase_auth',
    });
    setGuidedAuthError(resolved);
    setErrorMsg(fallbackMessage || resolved.problem);
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setGuidedAuthError(null);
    setInfoMsg(null);
    setShowEmailConsoleGuide(false);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setAuthError(
        'Please enter both your email address and password.',
        'Please enter both your email address and password.'
      );
      return;
    }
    if (mode === 'register' && password.length < 6) {
      setAuthError('Password must be at least 6 characters.', 'Password must be at least 6 characters.');
      return;
    }
    if (mode === 'register' && !displayName.trim()) {
      setAuthError('Please enter the staff member full name.', 'Please enter the staff member full name.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'signin') {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      } else {
        const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
        await updateProfile(cred.user, { displayName: displayName.trim() });
        await sendEmailVerification(cred.user);
        setInfoMsg(
          'Account created. A verification email has been sent to your inbox — verify your email to unlock Firestore access.'
        );
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed') {
        setShowEmailConsoleGuide(true);
        setAuthError(
          err,
          'Email/Password sign-in is not enabled yet in your Firebase project. Enable it in Firebase Console or use Sign in with Google below.'
        );
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setAuthError(
          err,
          'Invalid email or password. Check your credentials or register a new staff account.'
        );
      } else if (code === 'auth/email-already-in-use') {
        setAuthError(err, 'An account with this email already exists. Switch to Sign In instead.');
      } else if (code === 'auth/invalid-email') {
        setAuthError(err, 'Please enter a valid email address.');
      } else {
        setAuthError(err);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setGuidedAuthError(null);
    setInfoMsg(null);
    setShowEmailConsoleGuide(false);
    setShowDomainConsoleGuide(false);
    setBusy(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError(err, 'Google sign-in popup was closed before completing.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError(err, 'Popup was blocked by the browser. Please allow popups for this site and try again.');
      } else if (code === 'auth/unauthorized-domain') {
        const currentHost = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setShowDomainConsoleGuide(true);
        setAuthError(
          err,
          `Google Sign-In is blocked because "${currentHost}" is not yet in Firebase Authorized Domains for project "${firebaseProjectId}". Add this domain in Firebase Console (steps below) or sign in with Email & Password.`
        );
      } else {
        setAuthError(err);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!unverifiedUser) return;
    setBusy(true);
    setErrorMsg(null);
    setGuidedAuthError(null);
    try {
      await sendEmailVerification(unverifiedUser);
      setInfoMsg(`Verification link resent to ${unverifiedUser.email}.`);
    } catch (err) {
      setAuthError(err, 'Could not send verification email.');
    } finally {
      setBusy(false);
    }
  };

  if (!isFirebaseConfigured) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-xl w-full bg-white border border-slate-200 rounded-lg p-8">
          <div className="flex items-center gap-3 mb-4">
            <Fuel className="w-6 h-6 text-slate-900" aria-hidden="true" />
            <h1 className="text-xl font-bold text-slate-900">FuelVision 360 — Firebase Setup Required</h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed mb-4">
            Cloud Firestore credentials are not configured yet. FuelVision 360 requires a live Firebase project and will not operate with mock data or browser storage.
          </p>
          <ol className="list-decimal list-inside space-y-2 text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-4">
            <li>Configure <code className="font-num text-xs">firebase-applet-config.json</code> or <code className="font-num text-xs">VITE_FIREBASE_*</code> environment variables.</li>
            <li>Enable Firebase Authentication (Google and/or Email/Password) in Firebase Console.</li>
            <li>Deploy <code className="font-num text-xs">firestore.rules</code> to your Firestore database.</li>
          </ol>
        </div>
      </div>
    );
  }

  if (unverifiedUser) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-lg p-8 space-y-5">
          <div className="flex items-center gap-3">
            <Mail className="w-6 h-6 text-amber-600" aria-hidden="true" />
            <h1 className="text-lg font-bold text-slate-900">Verify Your Email Address</h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            Signed in as <strong className="text-slate-900">{unverifiedUser.email}</strong>. Firestore security rules require a verified email address before reading or saving petrol pump records.
          </p>
          {errorMsg && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700">
              {errorMsg}
            </div>
          )}
          {infoMsg && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
              {infoMsg}
            </div>
          )}
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => void onReloadAuthUser()}
              disabled={busy}
              className="w-full px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors"
            >
              I Have Verified — Continue
            </button>
            <button
              type="button"
              onClick={handleResendVerification}
              disabled={busy}
              className="w-full px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
            >
              Resend Verification Email
            </button>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="w-full px-4 py-2 text-sm font-medium text-slate-500 hover:text-slate-900 transition-colors"
            >
              Sign Out and Use Another Account
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col-reverse lg:flex-row">
      {/* Left Operational Brand Panel (below sign-in form on mobile) */}
      <div className="lg:w-[48%] bg-slate-900 text-slate-100 p-8 lg:p-12 flex flex-col justify-between relative overflow-hidden">
        <div className="relative z-10">
          <div className="hidden lg:flex items-center gap-2.5 text-white">
            <div className="w-9 h-9 rounded-lg bg-amber-500/20 border border-amber-400/35 flex items-center justify-center">
              <Fuel className="w-5 h-5 text-amber-400" aria-hidden="true" />
            </div>
            <span className="font-display text-lg font-bold tracking-tight">FuelVision 360</span>
          </div>

          {/* Curated Architectural Station Showcase Image */}
          <div className="mt-6 lg:mt-8 relative rounded-xl overflow-hidden border border-slate-800 bg-gradient-to-br from-slate-800 to-slate-950 aspect-[16/9]">
            <img
              src={VISUAL_ASSETS.station}
              alt="Modern petrol station forecourt at dusk"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div
              className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/20 to-transparent"
              aria-hidden="true"
            />
            <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-xs text-slate-200">
              <span className="font-medium">MS &amp; HSD Forecourt Operations</span>
              <span className="text-amber-300 font-medium">Real-Time Audit Control</span>
            </div>
          </div>

          <div className="mt-6 max-w-lg">
            <h1 className="font-display text-2xl lg:text-3xl font-bold tracking-[-0.01em] text-white leading-snug [text-wrap:balance]">
              Daily petrol pump operations, cash control, and audit-grade financial reporting.
            </h1>
            <p className="mt-3 text-sm text-slate-300 leading-relaxed">
              Complete petrol station operations — MS &amp; HSD nozzle meter readings, tank dips, UTR-verified collections, credit ledger, denomination tallies, expenses, lubricants, and 16 configurable audit reports.
            </p>
          </div>

          <div className="mt-6 pt-6 border-t border-slate-800 space-y-3.5 max-w-lg text-sm">
            <div className="flex items-start gap-3">
              <span className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-300 inline-flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                <CheckCircle2 className="w-4 h-4" />
              </span>
              <p className="text-slate-300">
                <strong className="text-white font-medium">Transactional Cloud Firestore Persistence</strong> — Optimistic concurrency, idempotent UTR settlement, hard-locked approvals, and immutable audit logs.
              </p>
            </div>
            <div className="flex items-start gap-3">
              <span className="w-8 h-8 rounded-lg bg-sky-500/15 text-sky-300 inline-flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                <ShieldCheck className="w-4 h-4" />
              </span>
              <p className="text-slate-300">
                <strong className="text-white font-medium">Five-Role RBAC Enforcement</strong> — Shift Operator, Supervisor/Manager, Owner, Admin, and Super Admin enforced across UI, Cloud Functions, and Firestore Security Rules.
              </p>
            </div>
          </div>
        </div>

        <div className="relative z-10 mt-8 pt-5 border-t border-slate-800 text-xs text-slate-400 flex items-center justify-between gap-4">
          <span>FuelVision 360 · Station Operations &amp; Audit</span>
          <span>INR (₹) · DD-MM-YYYY</span>
        </div>
      </div>

      {/* Right Sign-In Panel (first above the fold on mobile) */}
      <div className="flex-1 flex flex-col items-center justify-center p-5 sm:p-10 lg:p-14">
        <div className="lg:hidden w-full max-w-md mb-5 flex items-center gap-2.5 text-slate-900">
          <div className="w-8 h-8 rounded-md bg-slate-900 flex items-center justify-center">
            <Fuel className="w-4 h-4 text-amber-400" aria-hidden="true" />
          </div>
          <span className="font-display text-base font-bold tracking-tight">FuelVision 360</span>
        </div>
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-6 sm:p-8">
          <div className="mb-6 flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                {mode === 'signin' ? 'Sign In' : 'Create Account'}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Sign in with Firebase Authentication to access station operations.
              </p>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
                  <span>Light</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                  <span>Dark</span>
                </>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={busy}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors disabled:opacity-60"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
              />
              <path
                fill="#34A853"
                d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
              />
              <path
                fill="#EA4335"
                d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
              />
            </svg>
            Continue with Google
          </button>

          <div className="my-6 flex items-center gap-3">
            <div className="flex-1 h-px bg-slate-200" />
            <span className="text-xs text-slate-500">or use email and password</span>
            <div className="flex-1 h-px bg-slate-200" />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md mb-5">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setErrorMsg(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors ${
                mode === 'signin'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg(null);
              }}
              className={`flex-1 py-1.5 text-xs font-medium rounded transition-colors ${
                mode === 'register'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
          </div>

          {guidedAuthError ? (
            <GuidedErrorAlert
              error={guidedAuthError}
              variant="inline"
              onDismiss={() => {
                setGuidedAuthError(null);
                setErrorMsg(null);
              }}
              className="mb-4"
            />
          ) : errorMsg ? (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-md flex items-start gap-2 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          ) : null}

          {showEmailConsoleGuide && (
            <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1">
              <p className="font-semibold">How to enable Email/Password login in Firebase:</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>
                  Open Firebase Console for project <code className="font-num">{firebaseProjectId}</code>.
                </li>
                <li>Go to Authentication → Sign-in method → Add new provider → Email/Password.</li>
                <li>Toggle Enable and save, then retry signing in here.</li>
              </ol>
            </div>
          )}

          {showDomainConsoleGuide && (
            <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1.5">
              <p className="font-semibold">How to authorize this domain for Google Sign-In:</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>
                  Open{' '}
                  <a
                    href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`}
                    target="_blank"
                    rel="noreferrer"
                    className="underline font-medium"
                  >
                    Firebase Console → Authentication → Settings → Authorized domains
                  </a>
                  .
                </li>
                <li>
                  Click <strong>Add domain</strong> and add:{' '}
                  <code className="font-num px-1 py-0.5 bg-white border border-amber-200 rounded">
                    {typeof window !== 'undefined' ? window.location.hostname : ''}
                  </code>
                </li>
                <li>Retry <strong>Continue with Google</strong>, or sign in directly below with Email &amp; Password.</li>
              </ol>
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
              {infoMsg}
            </div>
          )}

          <form onSubmit={handleEmailAuth} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g., Ramesh Kumar"
                  required
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 mb-1">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@station.in"
                required
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                required
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              {busy
                ? 'Please wait...'
                : mode === 'signin'
                ? 'Sign In with Email'
                : 'Create Operator Account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
