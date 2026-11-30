import { Navigate, Route, Routes } from 'react-router';
import { RedirectIfAuthenticated, RequireAuth } from './auth/RouteGuards';
import { AppLayout } from './layout/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { MonitorDetailPage } from './pages/MonitorDetailPage';
import { MonitorsPage } from './pages/MonitorsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { RegisterPage } from './pages/RegisterPage';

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
          <Route path="/monitors/:monitorId" element={<MonitorDetailPage />} />
          <Route
            path="/alerts"
            element={
              <PlaceholderPage title="Alerts" description="Alert channels and recent deliveries." />
            }
          />
          <Route
            path="/settings"
            element={<PlaceholderPage title="Settings" description="Organisation settings." />}
          />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
