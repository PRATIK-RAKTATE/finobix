import { AiActivityPage } from './pages/AiActivityPage';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppLayout } from './components/AppLayout';
import { ToastProvider } from './components/Toast';
import { Skeleton } from './components/ui';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { AddPage } from './pages/AddPage';
import { AdvancedScanningPage } from './pages/AdvancedScanningPage';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { MailsPage } from './pages/MailsPage';
import { PrivacyPage, TermsPage } from './pages/legal/LegalPages';
import { SetupPage } from './pages/SetupPage';
import { SettingsPage } from './pages/SettingsPage';
import { StatementDetailPage } from './pages/StatementDetailPage';
import { StatementsPage } from './pages/StatementsPage';
import { TransactionsPage } from './pages/TransactionsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute() {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="dottedBg flex min-h-screen items-center justify-center p-6">
        <div className="finobix-card-elevated w-full max-w-md space-y-3 p-6">
          <Skeleton className="h-6 w-36" />
          <Skeleton className="h-28 w-full" />
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: `${location.pathname}${location.search}` }} replace />;
  }

  return <Outlet />;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <BrowserRouter>
          <AuthProvider>
            <ToastProvider>
              <Routes>
                <Route path="/login" element={<AuthPage mode="login" />} />
                <Route path="/register" element={<AuthPage mode="register" />} />
                <Route path="/privacy" element={<PrivacyPage />} />
                <Route path="/terms" element={<TermsPage />} />
                <Route element={<ProtectedRoute />}>
                  <Route element={<AppLayout />}>
                    <Route path="/" element={<DashboardPage />} />
                    <Route path="/transactions" element={<TransactionsPage />} />
                    {/* Old bookmarks: the review page is gone. */}
                    <Route path="/review" element={<Navigate to="/transactions" replace />} />
                    <Route path="/add" element={<AddPage />} />
                    <Route path="/mails" element={<MailsPage />} />
                    <Route path="/statements" element={<StatementsPage />} />
                    <Route path="/statements/:id" element={<StatementDetailPage />} />
                    <Route path="/ai" element={<AiActivityPage />} />
                    <Route path="/setup" element={<SetupPage />} />
                    <Route path="/settings" element={<SettingsPage />} />
                    {/* Reached by URL only: no link in the navigation. */}
                    <Route path="/advanced_scanning" element={<AdvancedScanningPage />} />
                  </Route>
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </ToastProvider>
          </AuthProvider>
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
export default App;
