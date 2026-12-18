import type { PermissionCode } from '@chamber/contracts';
import { lazy, Suspense, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './lib/AuthProvider';
import { useAuth } from './lib/auth-context';
import { ActivitiesPage } from './pages/ActivitiesPage';
import { ActivityDetailPage } from './pages/ActivityDetailPage';
import { AdminAuditLogsPage } from './pages/AdminAuditLogsPage';
import { AdminRolesPage } from './pages/AdminRolesPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { ConfigPage } from './pages/ConfigPage';
import { DuesAssessmentDetailPage } from './pages/DuesAssessmentDetailPage';
import { DuesLedgerPage } from './pages/DuesLedgerPage';
import { ImportsPage } from './pages/ImportsPage';
import { LoginPage } from './pages/LoginPage';
import { MemberDetailPage } from './pages/MemberDetailPage';
import { MembersListPage } from './pages/MembersListPage';
import { NoAccessPage } from './pages/NoAccessPage';
import { StatsPage } from './pages/StatsPage';
import { WithdrawalCandidatesPage } from './pages/WithdrawalCandidatesPage';
import { WorkbenchPage } from './pages/WorkbenchPage';

const AiAssistantPage = lazy(() =>
  import('./pages/AiAssistantPage').then((mod) => ({ default: mod.AiAssistantPage })),
);
const ServicesPage = lazy(() =>
  import('./pages/ServicesPage').then((mod) => ({ default: mod.ServicesPage })),
);

function LoadingScreen() {
  return (
    <div className="min-h-screen bg-warm-paper flex items-center justify-center px-4">
      <div className="text-sm text-pine font-medium">正在加载会话信息...</div>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <LoadingScreen />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function RequirePermission({
  anyOf,
  children,
}: {
  anyOf: readonly PermissionCode[];
  children: ReactNode;
}) {
  const { user, isLoading, hasAnyPermission } = useAuth();
  if (isLoading) {
    return <LoadingScreen />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (!hasAnyPermission(anyOf)) {
    return <Navigate to={user.defaultRoute} replace />;
  }
  return <>{children}</>;
}

function HomeRedirect() {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <LoadingScreen />;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={user.defaultRoute} replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/no-access"
            element={
              <RequireAuth>
                <NoAccessPage />
              </RequireAuth>
            }
          />
          <Route
            path="/workbench"
            element={
              <RequirePermission anyOf={['workbench:read']}>
                <WorkbenchPage />
              </RequirePermission>
            }
          />
          <Route
            path="/ai"
            element={
              <RequirePermission anyOf={['ai:use']}>
                <Suspense fallback={<LoadingScreen />}>
                  <AiAssistantPage />
                </Suspense>
              </RequirePermission>
            }
          />
          <Route
            path="/members"
            element={
              <RequirePermission anyOf={['members:read']}>
                <MembersListPage />
              </RequirePermission>
            }
          />
          <Route
            path="/members/withdrawal-candidates"
            element={
              <RequirePermission anyOf={['members:withdrawal_review']}>
                <WithdrawalCandidatesPage />
              </RequirePermission>
            }
          />
          <Route
            path="/members/:id"
            element={
              <RequirePermission anyOf={['members:read']}>
                <MemberDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="/imports"
            element={
              <RequirePermission anyOf={['members:import']}>
                <ImportsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/dues"
            element={
              <RequirePermission anyOf={['dues:read_full', 'dues:read_finance']}>
                <DuesLedgerPage />
              </RequirePermission>
            }
          />
          <Route
            path="/dues/assessments/:id"
            element={
              <RequirePermission anyOf={['dues:read_full', 'dues:read_finance']}>
                <DuesAssessmentDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="/activities"
            element={
              <RequirePermission anyOf={['activities:read', 'sponsorships:finance']}>
                <ActivitiesPage />
              </RequirePermission>
            }
          />
          <Route
            path="/activities/:id"
            element={
              <RequirePermission anyOf={['activities:read']}>
                <ActivityDetailPage />
              </RequirePermission>
            }
          />
          <Route
            path="/services"
            element={
              <RequirePermission anyOf={['services:read']}>
                <Suspense fallback={<LoadingScreen />}>
                  <ServicesPage />
                </Suspense>
              </RequirePermission>
            }
          />
          <Route
            path="/stats"
            element={
              <RequirePermission anyOf={['stats:read']}>
                <StatsPage />
              </RequirePermission>
            }
          />
          <Route
            path="/config"
            element={
              <RequirePermission anyOf={['config:manage']}>
                <ConfigPage />
              </RequirePermission>
            }
          />
          <Route
            path="/admin/users"
            element={
              <RequirePermission anyOf={['users:manage']}>
                <AdminUsersPage />
              </RequirePermission>
            }
          />
          <Route
            path="/admin/roles"
            element={
              <RequirePermission anyOf={['roles:manage']}>
                <AdminRolesPage />
              </RequirePermission>
            }
          />
          <Route
            path="/admin/audit-logs"
            element={
              <RequirePermission anyOf={['audit:read']}>
                <AdminAuditLogsPage />
              </RequirePermission>
            }
          />
          <Route path="/" element={<HomeRedirect />} />
          <Route path="*" element={<HomeRedirect />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
