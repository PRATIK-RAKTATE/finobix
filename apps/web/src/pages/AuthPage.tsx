import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail, Moon, Sun, User } from 'lucide-react';
import { FinobixBrandMark } from '../components/BrandMark';
import { AuthAmbientWaves } from '../components/AuthAmbientWaves';
import { FINOBIX_INPUT_CLASS, FINOBIX_PRIMARY_BTN_CLASS } from '../components/ui';
import { api, ApiClientError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { preloadPath } from '../lib/pages';
import { useTheme } from '../lib/theme';

const MINIMAL_CUES = [
  'Bank & UPI alert sync',
  'Gmail statement intelligence',
  'Instant receipt capture',
  'Private INR ledger',
] as const;

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { isAuthenticated, isLoading, applyAuthSession } = useAuth();
  const { resolvedTheme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const expired = mode === 'login' && searchParams.get('expired') === '1';

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [cueIndex, setCueIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const stageRef = useRef<HTMLDivElement | null>(null);

  // The page that opens after signing in, fetched while the form is filled in. Code only, no data.
  useEffect(() => {
    const timer = window.setTimeout(() => preloadPath(mode === 'register' ? '/setup' : '/'), 1000);
    return () => window.clearTimeout(timer);
  }, [mode]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCueIndex((prev) => (prev + 1) % MINIMAL_CUES.length);
    }, 3400);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const handlePointerMove = (e: PointerEvent) => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        el.style.setProperty('--mx', `${x.toFixed(2)}%`);
        el.style.setProperty('--my', `${y.toFixed(2)}%`);
      });
    };
    el.addEventListener('pointermove', handlePointerMove, { passive: true });
    return () => {
      el.removeEventListener('pointermove', handlePointerMove);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  if (!isLoading && isAuthenticated) {
    const from = (location.state as { from?: string } | null)?.from || (mode === 'register' ? '/setup' : '/');
    return <Navigate to={from} replace />;
  }

  const switchMode = (target: 'login' | 'register') => {
    if (target === mode) return;
    setFormError(null);
    setFieldErrors({});
    navigate(target === 'login' ? '/login' : '/register', { state: location.state });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const localErrors: Record<string, string> = {};

    if (!email.trim() || !email.includes('@')) {
      localErrors.email = 'Enter a valid email address.';
    }
    if (password.length < 8) {
      localErrors.password = 'Password must be at least 8 characters.';
    }
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const auth =
        mode === 'register'
          ? await api.register({ email: email.trim(), password, name: name.trim() || undefined })
          : await api.login({ email: email.trim(), password });

      applyAuthSession(auth);
      const from = (location.state as { from?: string } | null)?.from || (mode === 'register' ? '/setup' : '/');
      navigate(from, { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFieldErrors(err.fieldErrors);
        setFormError(err.detail);
      } else {
        setFormError('Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const activeCue = MINIMAL_CUES[cueIndex] ?? MINIMAL_CUES[0];

  return (
    <div
      ref={stageRef}
      style={{ '--mx': '50%', '--my': '38%' } as React.CSSProperties}
      className="dottedBg relative flex min-h-screen flex-col justify-between overflow-x-clip text-[var(--color-ink-primary)]"
    >
      <AuthAmbientWaves />

      {/* Minimal top bar */}
      <header className="finobix-container relative z-10 flex w-full items-center justify-between px-4 pt-5 sm:px-6 min-[1336px]:px-0">
        <div className="flex items-center gap-2.5">
          <div className="rounded-full bg-[var(--color-surface-pill)] p-[6px]">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-subtle">
              <FinobixBrandMark className="h-5 w-5" />
            </span>
          </div>
          <span className="text-[15px] font-bold tracking-tight text-[var(--color-ink-primary)]">Finobix</span>
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          aria-label="Toggle color theme"
          className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-xs font-semibold uppercase tracking-[0.04em] text-[var(--color-ink-primary)] shadow-subtle transition hover:border-[var(--color-border-focus)]"
        >
          {resolvedTheme === 'dark' ? (
            <>
              <Sun className="h-3.5 w-3.5" />
              <span>Light</span>
            </>
          ) : (
            <>
              <Moon className="h-3.5 w-3.5" />
              <span>Dark</span>
            </>
          )}
        </button>
      </header>

      {/* Centered Orbital Hero + Elevated Auth Card */}
      <main className="relative z-10 mx-auto flex w-full max-w-[436px] flex-1 flex-col items-center justify-center px-4 py-7 sm:py-9">
        {/* Levitating Finobix Orbital Emblem */}
        <div className="ai-enter-1 ai-levitate relative flex h-16 w-16 items-center justify-center">
          <div
            className="ai-orbit-cw absolute -inset-2 rounded-full border border-[#375390]/25 dark:border-[#7ea6ff]/25"
            aria-hidden="true"
          >
            <span className="absolute -top-0.5 left-1/2 h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-[#375390] dark:bg-[#7ea6ff]" />
          </div>
          <div
            className="ai-orbit-ccw absolute -inset-4 rounded-full border border-dashed border-[#42c251]/35"
            aria-hidden="true"
          >
            <span className="absolute top-1/2 -right-0.5 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-[#42c251]" />
          </div>
          <div className="rounded-full bg-[var(--color-surface-pill)] p-[7px] shadow-subtle">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--color-border-faded)] bg-[var(--color-surface)] text-[var(--color-ink-primary)] shadow-control">
              <FinobixBrandMark className="h-6 w-6" />
            </div>
          </div>
        </div>

        {/* Heading + Cross-fading Cue Pill */}
        <div className="ai-enter-2 mt-4 text-center">
          <h1 className="text-[24px] font-semibold tracking-tight text-[var(--color-ink-primary)] sm:text-[26px]">
            {mode === 'login' ? 'Sign in to Finobix' : 'Create your account'}
          </h1>
          <div className="mt-2 flex h-6 items-center justify-center">
            <span
              key={cueIndex}
              className="ai-tagline-in inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)]/90 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--color-ink-secondary)] shadow-subtle"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#42c251]" />
              <span>{activeCue}</span>
            </span>
          </div>
        </div>

        {/* Elevated Card */}
        <div className="ai-enter-3 finobix-card-elevated mt-5 w-full p-6 sm:p-7">
          {/* Segmented Pill Switch */}
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="grid grid-cols-2 gap-1.5 rounded-[10px] bg-[var(--color-surface-pill)] p-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`h-[34px] rounded-[6px] text-[12px] font-semibold uppercase tracking-[0.04em] transition ${
                mode === 'login'
                  ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                  : 'bg-[var(--color-surface)] text-[var(--color-ink-secondary)] shadow-subtle hover:text-[var(--color-ink-primary)]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => switchMode('register')}
              className={`h-[34px] rounded-[6px] text-[12px] font-semibold uppercase tracking-[0.04em] transition ${
                mode === 'register'
                  ? 'bg-[#20294C] text-white shadow-control dark:bg-white dark:text-[#20294C]'
                  : 'bg-[var(--color-surface)] text-[var(--color-ink-secondary)] shadow-subtle hover:text-[var(--color-ink-primary)]'
              }`}
            >
              Create account
            </button>
          </div>

          {expired ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-[10px] border border-[var(--color-warning-border)] bg-[var(--color-warning-bg)] p-3 text-xs text-[var(--color-warning-text)]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Your session expired or was signed out. Please sign in again.</span>
            </div>
          ) : null}

          {formError ? (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-[10px] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs text-[var(--color-danger-text)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4" noValidate>
            <div
              className={`grid transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                mode === 'register' ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0'
              }`}
              aria-hidden={mode !== 'register'}
            >
              <div className="overflow-hidden">
                <div className="pb-0.5">
                  <label
                    htmlFor="auth-name"
                    className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
                  >
                    Full name <span className="font-normal lowercase text-[var(--color-ink-soft)]">(optional)</span>
                  </label>
                  <div className="relative mt-1.5">
                    <User
                      className={`pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 transition-colors ${
                        focusedField === 'name' ? 'text-[var(--color-border-focus)]' : 'text-[var(--color-ink-soft)]'
                      }`}
                    />
                    <input
                      id="auth-name"
                      type="text"
                      autoComplete="name"
                      tabIndex={mode === 'register' ? 0 : -1}
                      value={name}
                      onFocus={() => setFocusedField('name')}
                      onBlur={() => setFocusedField((prev) => (prev === 'name' ? null : prev))}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Aarav Sharma"
                      className={`${FINOBIX_INPUT_CLASS} pl-9`}
                    />
                  </div>
                  {fieldErrors.name ? (
                    <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.name}</p>
                  ) : null}
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="auth-email"
                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
              >
                Email
              </label>
              <div className="relative mt-1.5">
                <Mail
                  className={`pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 transition-colors ${
                    focusedField === 'email' ? 'text-[var(--color-border-focus)]' : 'text-[var(--color-ink-soft)]'
                  }`}
                />
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onFocus={() => setFocusedField('email')}
                  onBlur={() => setFocusedField((prev) => (prev === 'email' ? null : prev))}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className={`${FINOBIX_INPUT_CLASS} pl-9`}
                />
              </div>
              {fieldErrors.email ? (
                <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.email}</p>
              ) : null}
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]"
              >
                Password
              </label>
              <div className="relative mt-1.5">
                <Lock
                  className={`pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 transition-colors ${
                    focusedField === 'password' ? 'text-[var(--color-border-focus)]' : 'text-[var(--color-ink-soft)]'
                  }`}
                />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                  value={password}
                  onFocus={() => setFocusedField('password')}
                  onBlur={() => setFocusedField((prev) => (prev === 'password' ? null : prev))}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className={`${FINOBIX_INPUT_CLASS} pr-10 pl-9`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded-[6px] p-1.5 text-[var(--color-ink-soft)] transition hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink-primary)]"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {fieldErrors.password ? (
                <p className="mt-1 text-xs text-[var(--color-danger-text)]">{fieldErrors.password}</p>
              ) : null}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className={`${FINOBIX_PRIMARY_BTN_CLASS} ai-sheen relative h-[44px] w-full overflow-hidden`}
            >
              <span className="relative">
                {submitting
                  ? mode === 'login'
                    ? 'Signing in…'
                    : 'Creating account…'
                  : mode === 'login'
                    ? 'Continue'
                    : 'Create account'}
              </span>
              <ArrowRight className="relative h-4 w-4" />
            </button>
          </form>

          <div className="mt-5 border-t border-[var(--color-border-faded)] pt-4 text-center text-xs text-[var(--color-ink-secondary)]">
            {mode === 'login' ? (
              <>
                New to Finobix?{' '}
                <Link
                  to="/register"
                  state={location.state}
                  className="font-semibold text-[var(--color-ink-primary)] underline decoration-[var(--color-border)] underline-offset-4 hover:decoration-[var(--color-border-focus)]"
                >
                  Create an account
                </Link>
              </>
            ) : (
              <>
                Already have an account?{' '}
                <Link
                  to="/login"
                  state={location.state}
                  className="font-semibold text-[var(--color-ink-primary)] underline decoration-[var(--color-border)] underline-offset-4 hover:decoration-[var(--color-border-focus)]"
                >
                  Sign in
                </Link>
              </>
            )}
          </div>
        </div>
      </main>

      <footer className="relative z-10 pb-5 text-center text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-ink-soft)]">
        Finobix · Bank SMS &amp; Gmail Finance Ledger
        <span className="mt-1.5 flex justify-center gap-4 normal-case tracking-normal">
          <Link to="/privacy" className="hover:underline">Privacy policy</Link>
          <Link to="/terms" className="hover:underline">Terms of service</Link>
        </span>
      </footer>
    </div>
  );
}
