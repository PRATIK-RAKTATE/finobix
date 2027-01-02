import { Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { AppLayout } from './components/AppLayout';
import { PageErrorBoundary } from './components/PageErrorBoundary';
import { PageProgress } from './components/PageProgress';
import { ToastProvider } from './components/Toast';
import { AuthProvider, useAuth } from './lib/auth';
import { boot } from './lib/boot';
import { pages } from './lib/pages';
import { queryClient } from './lib/queryClient';
import { ThemeProvider } from './lib/theme';

function ProtectedRoute() {
  const { isAuthenticated, isLoading, sessionError, retrySession, skipSession } = useAuth();
  const location = useLocation();

  useEffect(() => {
    if (!sessionError) return;
    boot.fail({
      ...SESSION_ERROR_TEXT[sessionError],
      onRetry: retrySession,
      otherLabel: 'Go to sign in',
      onOther: skipSession,
    });
    // Try again by itself when the device is back online.
    window.addEventListener('online', retrySession);
    return () => window.removeEventListener('online', retrySession);
  }, [sessionError, retrySession, skipSession]);

  // The start screen (index.html) covers the page while the session is checked, and shows its errors.
  if (isLoading || sessionError) return null;

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: `${location.pathname}${location.search}` }} replace />;
  }

  return <Outlet />;
}

const SESSION_ERROR_TEXT = {
  offline: { title: 'You are offline', detail: 'Connect to the internet. Finobix will open by itself when you are back online.' },
  unreachable: { title: 'Finobix cannot be reached', detail: 'Our server did not answer. Your data is safe. Check your connection and try again.' },
  server: { title: 'Finobix has a problem right now', detail: 'Our server could not open your account. Your data is safe. Try again in a minute.' },
};

/** Sign-in and legal pages. Sign-in waits for the session check, so a signed-in person does not see the form flash. */
function PublicPages() {
  const { isLoading } = useAuth();
  const { pathname } = useLocation();
  if (isLoading && (pathname === '/login' || pathname === '/register')) return null;
  return (
    <PageErrorBoundary resetKey={pathname}>
      <Outlet />
    </PageErrorBoundary>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <BrowserRouter>
          <AuthProvider>
            <ToastProvider>
              <PageProgress />
              <Suspense fallback={null}>
                <Routes>
                  <Route element={<PublicPages />}>
                    <Route path="/login" element={<pages.login.Component mode="login" />} />
                    <Route path="/register" element={<pages.register.Component mode="register" />} />
                    <Route path="/privacy" element={<pages.privacy.Component />} />
                    <Route path="/terms" element={<pages.terms.Component />} />
                  </Route>
                  <Route element={<ProtectedRoute />}>
                    <Route element={<AppLayout />}>
                      <Route path="/" element={<pages.home.Component />} />
                      <Route path="/transactions" element={<pages.transactions.Component />} />
                      {/* Old bookmarks: the review page is gone. */}
                      <Route path="/review" element={<Navigate to="/transactions" replace />} />
                      <Route path="/add" element={<pages.add.Component />} />
                      <Route path="/mails" element={<pages.mails.Component />} />
                      <Route path="/statements" element={<pages.statements.Component />} />
                      <Route path="/statements/:id" element={<pages.statement.Component />} />
                      <Route path="/ai" element={<pages.ai.Component />} />
                      <Route path="/setup" element={<pages.setup.Component />} />
                      <Route path="/settings" element={<pages.settings.Component />} />
                      {/* Reached by URL only: no link in the navigation. */}
                      <Route path="/advanced_scanning" element={<pages.scan.Component />} />
                    </Route>
                  </Route>
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Suspense>
            </ToastProvider>
          </AuthProvider>
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
export default App;
