import type { PermissionCode } from '@chamber/contracts';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './lib/AuthProvider';
import { useAuth } from './lib/auth-context';
import { AdminAuditLogsPage } from './pages/AdminAuditLogsPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { LoginPage } from './pages/LoginPage';
import { ModulePlaceholderPage } from './pages/ModulePlaceholderPage';
import { NoAccessPage } from './pages/NoAccessPage';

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
                <ModulePlaceholderPage
                  title="理事长工作台"
                  subtitle="待催缴提醒清单、待核实清单与待定金额汇总"
                  stageTag="M1 · 即将开放（T7）"
                  description="理事长工作台将聚合 4 级优先级催缴提醒、待核实会费与待定金额清单，方便电脑端与 390px 手机端快速跟进。"
                />
              </RequirePermission>
            }
          />
          <Route
            path="/members"
            element={
              <RequirePermission anyOf={['members:read']}>
                <ModulePlaceholderPage
                  title="会员名册"
                  subtitle="会员档案、主/关联单位、在任职务与入会资格管理"
                  stageTag="M1 · 即将开放（T3）"
                  description="会员名册将支持按姓名、单位、职务、行业、会籍状态与信息待补筛选，并严格按岗位隔离手机号字段。"
                />
              </RequirePermission>
            }
          />
          <Route
            path="/imports"
            element={
              <RequirePermission anyOf={['members:import']}>
                <ModulePlaceholderPage
                  title="名单导入"
                  subtitle="Excel 两步预检导入、敏感列自动屏蔽与冲突人工裁决"
                  stageTag="M1 · 即将开放（T4）"
                  description="名单导入将提供 .xlsx 上传预检、敏感列自动屏蔽提醒、疑似重复单位与同名人员人工裁决及事务入库。"
                />
              </RequirePermission>
            }
          />
          <Route
            path="/dues"
            element={
              <RequirePermission anyOf={['dues:read_full', 'dues:read_finance']}>
                <ModulePlaceholderPage
                  title="会费台账"
                  subtitle="年度应缴生成、收款登记、并发防超收与按角色裁剪导出"
                  stageTag="M1 · 即将开放（T5 / T6）"
                  description="会费台账将支持年度应缴管理、分次收款登记、凭证号拆分核对与财务/完整双视图导出。"
                />
              </RequirePermission>
            }
          />
          <Route
            path="/stats"
            element={
              <RequirePermission anyOf={['stats:read']}>
                <ModulePlaceholderPage
                  title="统计概览"
                  subtitle="会员结构分布、职务 1/3 比例提示与年度收缴汇总对账"
                  stageTag="M1 · 即将开放（T7）"
                  description="统计概览将展示正常会员结构、职务 1/3 比例提示及严格满足财务恒等式的年度收缴概况。"
                />
              </RequirePermission>
            }
          />
          <Route
            path="/config"
            element={
              <RequirePermission anyOf={['config:manage']}>
                <ModulePlaceholderPage
                  title="规则与字典配置"
                  subtitle="年度会费标准版本、单位类型/行业同义词与提醒参数"
                  stageTag="M1 · 即将开放（T5）"
                  description="规则配置将支持各年度版本化会费标准维护、单位类型与行业同义词管理，修改标准不影响已生成的历史应缴。"
                />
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
