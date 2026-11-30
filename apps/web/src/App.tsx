import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { RedirectIfAuthenticated, RequireAuth } from './auth/RouteGuards';
import { AppLayout } from './layout/AppLayout';
import { AlertsPage } from './pages/AlertsPage';
import { LoginPage } from './pages/LoginPage';
import { MonitorsPage } from './pages/MonitorsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { SettingsPage } from './pages/SettingsPage';
import { FullPageSpinner } from './components/Spinner';

// The chart library is most of the bundle and only the monitor page uses it, so that page
// is loaded on first visit instead of with the app.
const MonitorDetailPage = lazy(() =>
  import('./pages/MonitorDetailPage').then((module) => ({ default: module.MonitorDetailPage })),
);
// The public status page is often the only page a visitor opens: it shouldn't download the
// signed-in app's pages, and they shouldn't download it.
const StatusPage = lazy(() =>
  import('./pages/StatusPage').then((module) => ({ default: module.StatusPage })),
);

export function App() {
  return (
    <Routes>
      <Route element={<RedirectIfAuthenticated />}>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
      </Route>

      <Route element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route index element={<Navigate to="/monitors" replace />} />
          <Route path="/monitors" element={<MonitorsPage />} />
          <Route
            path="/monitors/:monitorId"
            element={
              <Suspense fallback={<FullPageSpinner />}>
                <MonitorDetailPage />
              </Suspense>
            }
          />
          <Route path="/alerts" element={<AlertsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Route>

      {/* Public: no login, outside the route guards. */}
      <Route
        path="/status/:slug"
        element={
          <Suspense fallback={<FullPageSpinner />}>
            <StatusPage />
          </Suspense>
        }
      />

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
