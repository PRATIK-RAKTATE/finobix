import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { api, getToken, setToken, setUnauthorizedHandler, type AuthResponse, type UserProfile } from './api';

interface AuthContextValue {
  user: UserProfile | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  applyAuthSession: (auth: AuthResponse) => void;
  signOut: () => Promise<void>;
  clearLocalSession: (redirectToExpired?: boolean) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(getToken()));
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

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    api
      .getMe()
      .then((me) => {
        if (!cancelled) {
          setUser(me);
        }
      })
      .catch(() => {
        if (!cancelled && !getToken()) {
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const applyAuthSession = useCallback(
    (auth: AuthResponse) => {
      setToken(auth.accessToken);
      setUser(auth.user);
      setIsLoading(false);
      queryClient.clear();
    },
    [queryClient],
  );


  const signOut = useCallback(async () => {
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
