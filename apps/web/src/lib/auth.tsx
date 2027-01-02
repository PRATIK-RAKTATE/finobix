import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { api, ApiClientError, getToken, setToken, setUnauthorizedHandler, type AuthResponse, type UserProfile } from './api';
import { boot } from './boot';
import { preloadPath } from './pages';

/** The session could not be checked. The person may well be signed in, so the token is kept. */
export type SessionError = 'offline' | 'unreachable' | 'server';

const SESSION_TIMEOUT_MS = 20_000;
const SESSION_RETRY_MS = 800;

interface AuthContextValue {
  user: UserProfile | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  sessionError: SessionError | null;
  retrySession: () => void;
  /** Give up on the session check and show the sign-in page. */
  skipSession: () => void;
  applyAuthSession: (auth: AuthResponse) => void;
  signOut: () => Promise<void>;
  clearLocalSession: (redirectToExpired?: boolean) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(getToken()));
  const [sessionError, setSessionError] = useState<SessionError | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const clearLocalSession = useCallback(
    (redirectToExpired = false) => {
      setToken(null);
      setUser(null);
      queryClient.clear();
      if (redirectToExpired) {
        navigate('/login?expired=1', { replace: true });
      }
    },
    [navigate, queryClient],
  );

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      queryClient.clear();
      navigate('/login?expired=1', { replace: true });
    });
  }, [navigate, queryClient]);

  const stopCheck = useRef<(() => void) | null>(null);
  const checkSession = useCallback(() => {
    stopCheck.current?.();
    setSessionError(null);
    if (!getToken()) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    const controller = new AbortController();
    let stopped = false;
    const timeout = window.setTimeout(() => controller.abort(), SESSION_TIMEOUT_MS);
    stopCheck.current = () => {
      stopped = true;
      window.clearTimeout(timeout);
      controller.abort();
    };

    void (async () => {
      let problem: SessionError | null = null;
      for (let attempt = 1; ; attempt++) {
        try {
          const me = await api.getMe(controller.signal);
          if (stopped) return;
          setUser(me);
          boot.step(0.9);
          break;
        } catch (err) {
          if (stopped) return;
          // A 401 already removed the token and opened the sign-in page.
          if (!getToken()) {
            setUser(null);
            break;
          }
          // One silent second try covers a short network drop or a server restart.
          if (attempt === 1 && !controller.signal.aborted) {
            await new Promise((resolve) => window.setTimeout(resolve, SESSION_RETRY_MS));
            if (stopped) return;
            if (!controller.signal.aborted) continue;
          }
          const answered = err instanceof ApiClientError && err.status > 0;
          problem = answered ? 'server' : navigator.onLine === false ? 'offline' : 'unreachable';
          break;
        }
      }
      window.clearTimeout(timeout);
      setSessionError(problem);
      setIsLoading(false);
    })();
  }, []);

  useEffect(() => {
    checkSession();
    return () => stopCheck.current?.();
  }, [checkSession]);

  const skipSession = useCallback(() => {
    setSessionError(null);
    navigate('/login', { replace: true });
  }, [navigate]);

  const applyAuthSession = useCallback(
    (auth: AuthResponse) => {
      setToken(auth.accessToken);
      setUser(auth.user);
      setIsLoading(false);
      setSessionError(null);
      queryClient.clear();
    },
    [queryClient],
  );

  const signOut = useCallback(async () => {
    preloadPath('/login');
    try {
      if (getToken()) {
        await api.logout();
      }
    } catch {
      // Clear local session regardless of server response.
    } finally {
      setToken(null);
      setUser(null);
      queryClient.clear();
      navigate('/login', { replace: true });
    }
  }, [navigate, queryClient]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: Boolean(user && getToken()),
        sessionError,
        retrySession: checkSession,
        skipSession,
        applyAuthSession,
        signOut,
        clearLocalSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
