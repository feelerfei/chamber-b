import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ShieldCheck, Landmark, CheckCircle2 } from 'lucide-react';

function FoundationPlaceholderPage() {
  return (
    <div className="min-h-screen bg-warm-paper text-ink flex flex-col">
      <header className="bg-pine text-white border-b border-pine-deep">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-pine-deep border border-bronze/40 flex items-center justify-center shrink-0">
              <Landmark className="w-5 h-5 text-bronze" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-semibold tracking-wide truncate">
                天津市宁夏商会
              </h1>
              <p className="text-xs text-white/75 truncate">
                会员管理与服务系统
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-bronze/20 text-bronze-soft border border-bronze/40 shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            工程底座就绪
          </span>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-8">
        <section className="bg-warm-card border border-warm-border rounded-xl p-6 shadow-xs">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-bronze-soft text-bronze text-xs font-medium mb-4">
            <span>M0 · 基础架构</span>
          </div>
          <h2 className="text-xl font-semibold text-pine mb-2">
            系统工程底座已完成初始化
          </h2>
          <p className="text-sm text-ink-muted leading-relaxed mb-6">
            当前阶段已完成 Monorepo 工程脚手架、PostgreSQL 16 数据模型与不可篡改审计触发器、
            Fastify 后端健康检查以及商会沉稳主题视觉基线配置。业务模块将按计划陆续开放。
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-lg border border-warm-border bg-warm-paper/60 p-4">
              <div className="flex items-center gap-2 text-status-paid text-sm font-medium mb-1">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>数据强一致底座</span>
              </div>
              <p className="text-xs text-ink-muted">
                PostgreSQL 16 物理约束、向前追加迁移与只追加审计防篡改已生效。
              </p>
            </div>
            <div className="rounded-lg border border-warm-border bg-warm-paper/60 p-4">
              <div className="flex items-center gap-2 text-status-paid text-sm font-medium mb-1">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>商会视觉主题</span>
              </div>
              <p className="text-xs text-ink-muted">
                墨绿、暖白、铜金色板与 390px 手机端零横向溢出基线已就绪。
              </p>
            </div>
            <div className="rounded-lg border border-warm-border bg-warm-paper/60 p-4">
              <div className="flex items-center gap-2 text-status-paid text-sm font-medium mb-1">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>合规安全门禁</span>
              </div>
              <p className="text-xs text-ink-muted">
                全依赖商业开源许可扫描与静态密钥防泄露检查已接入流水线。
              </p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<FoundationPlaceholderPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
