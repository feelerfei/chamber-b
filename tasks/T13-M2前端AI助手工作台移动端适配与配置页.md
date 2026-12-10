# T13 — M2 前端 AI 助手工作台、移动端 390px 适配与配置监控页

- **里程碑**：M2（第二期：AI 助手）
- **前置依赖**：`T12` 通过 Gate 2
- **对应 Spec**：[05-第二期AI助手功能规格与数据模型.md](../specs/05-第二期AI助手功能规格与数据模型.md)（§一、§三、§四、§六）
- **覆盖业务验收**：**B01（UI 入口隔离）、B02–B04（事实卡片/引用跳转/幻觉警示）、B05（高危拒答跳转）、B06–B09（口述/拍照草稿核对确认表单）、B10（390px 手机适配与预算状态展示）**

---

## 一、目标范围
1. **导航与路由隔离（`AppShell.tsx`、`App.tsx`）**：
   - 在侧边栏新增「AI 助手」（`/ai`，仅当 `hasAnyPermission(['ai:use'])` 即理事长/秘书长可见）；
   - 路由守卫限制仅 `ai:use` 角色可进入 `/ai`，财务/会长/常务副会长/其他副会长直访 `/ai` 自动重定向至各自默认首页。
2. **AI 助手主工作台（`apps/web/src/pages/AiAssistantPage.tsx` 及子组件）**：
   - 保持商会“墨绿 + 暖白 + 少量铜金”视觉风格，全中文界面，严禁向业务用户暴露原始 UUID；
   - 顶部紧凑状态栏展示当前 AI 状态（在线 / 未配置 / 离线演示模式）、当日已用次数/估算费用与日上限进度；
   - 3 个清晰页签（桌面端横向标签 + 390px 手机端自适应零横向溢出）：
     1. **「智能只读查询」**：对话流 + 常用快捷提问芯片（如“2026 年应收实收与逾期汇总”“今年逾期且承诺日已过的会员”）+ 后端实算**系统权威事实卡片** + 可点击**原始记录直达链接** + 数字校验未通过时的醒目提醒条 + 高危写拒答时的管理页快捷入口；支持切换历史会话与新建对话；
     2. **「口述整理沟通」**：支持大输入框（提示手机端可直接点键盘语音听写输入）→ 点「生成沟通草稿」→ 展示**结构化可编辑核对表单**（如命中多位候选会员提供清晰下拉选择、保留原话对照、申请延期提示不自动生效延期）→ 核对后点「确认保存沟通」或「放弃草稿」；
     3. **「申请表拍照建档」**：拖拽/手机拍照选择获批申请表 JPG/PNG（醒目提示“严禁上传身份证复印件”）→ 点「识别并生成建档草稿」→ 展示**重名/相似单位预警卡片**、可编辑结构化建档表单、默认勾选「同时将本照片归档为该会员首份获批签批文件」→ 核对后点「确认建档」或「放弃草稿」；
   - 附带**「待确认草稿箱」**列表，支持随时继续核对未完成草稿或查看已确认记录跳转链接。
3. **规则配置页与审计页增强（`ConfigPage.tsx`、`format.ts`）**：
   - 在「规则配置」新增「AI 助手预算与隐私」区块（配置 `ai_daily_budget_fen`、`ai_daily_request_limit`、`ai_mask_phone_for_llm`）并展示近 30 天 AI 调用次数、Token 与估算费用只读汇总；
   - 在 `format.ts` 补齐 M2 新增审计动作中文映射（`AI_CHAT_QUERIED`、`AI_FORBIDDEN_INTENT_BLOCKED`、`AI_BUDGET_TRIPPED`、`AI_DRAFT_CREATED`、`AI_DRAFT_CONFIRMED`、`AI_DRAFT_DISCARDED`、`AI_ID_CARD_PHOTO_REJECTED`）。

## 二、明确不做
- 不引入第三方富文本或重型聊天 UI 依赖（保持纯 React + Tailwind CSS 4 + Lucide 零新增依赖）；
- 不修改 M1 已有核心业务页面行为。

## 三、TDD 与完成标准
1. 补充前端工具单测与 Playwright 冒烟测试 `e2e/tests/t13-ai-assistant-smoke.spec.ts`（覆盖桌面 `1440×900` 与手机 `390×844` 零横向溢出、弹窗/表单按钮完整可点、页面零原始 UUID、零 `pageerror` / 5xx）；
2. `pnpm test:coverage`、`pnpm lint`、`pnpm typecheck`、`pnpm build`（Web 最大 chunk 保持 < 500kB）、`pnpm check:licenses`、`pnpm check:secrets`、`pnpm test:e2e` 全绿。

---

## 执行记录（编码 Subagent，2026-12-10）
- 分支 / Commit：`dev/m2`（基线 `93ccfb8`，按纪律未自行执行 `git commit`）
- 改动概要：
  1. 导航与路由隔离：更新 `apps/web/src/components/AppShell.tsx`（侧边栏及移动端抽屉新增「AI 助手」`/ai`，严格受 `hasAnyPermission(['ai:use'])` 控制）与 `apps/web/src/App.tsx`（以 `React.lazy` + `Suspense` 按需拆包注册 `/ai` 路由并包裹 `<RequirePermission anyOf={['ai:use']}>`，非授权角色直访自动跳回 `user.defaultRoute`）。
  2. API 客户端封装：更新 `apps/web/src/lib/api-client.ts`，新增 `aiApi` 及具名包装函数（`getAiStatus`、`listAiConversations`、`getAiConversationMessages`、`sendAiChat`、`createCommunicationDraft`、`createMemberFromPhotoDraft`、`listAiDrafts`、`getAiDraft`、`confirmAiDraft`、`discardAiDraft`），新增 `configApi.getAiUsage` / `getAiUsageSummary`（`GET /api/v1/config/ai-usage?days=30`），并将 `configApi.updateSystemConfigs` 切换为 `PATCH /api/v1/config/system`。
  3. AI 助手工作台与子组件：新增 `apps/web/src/pages/AiAssistantPage.tsx` 及 `apps/web/src/components/ai/`（`AiStatusBar.tsx`、`AiChatTab.tsx`、`AiCommDraftTab.tsx`、`AiPhotoDraftTab.tsx`、`AiDraftsPanel.tsx`），遵循商会“墨绿 + 暖白 + 少量铜金”视觉体系，全中文界面且零原始 UUID 暴露：
     - 顶部紧凑状态栏展示 AI 模式（在线就绪 / 离线演示模式 / 未配置）、当日已用次数/上限、当日估算费用/日预算上限、熔断状态与手机号出库脱敏状态（`DEC-20`）；
     - 「智能只读查询」页签支持新建与切换历史会话（390px 折叠不撑宽）、快捷提问芯片、系统实算权威事实卡片 (`factCards`)、原始记录引用链接 (`citations`)、数字核对失败告警条 (`numericCheck`) 及高危写操作拦截卡与正式管理页跳转入口 (`blockedIntent`)；
     - 「口述整理沟通」页签支持语音听写提示与参考年度输入、口述原文对照、`warnings` 提醒、`REQUEST_DEFER` 不自动生效延期提示、多候选应缴选择（含无命中时关键词实时检索应缴）及结构化核对确认/放弃闭环；
     - 「申请表拍照建档」页签内置“严禁上传居民身份证”合规红线提示、身份证照 `422 AI_ID_CARD_REJECTED` 错误提示、原图预览、重名/相似单位预警卡片 (`duplicateWarnings`)、6 档标准职务/单位类型/行业字典下拉、默认勾选归档首份获批签批文件（`attachApprovalFile: true`，`DEC-22`），确认提交严格仅发送白名单字段；
     - 「待确认草稿箱」支持切换「仅看待确认 / 全部草稿」，待确认项支持「继续核对」自动切回对应页签载入核对表单，已确认项提供跳转正式记录链接。
  4. 规则配置页与审计页中文映射：新增 `apps/web/src/components/AiConfigPanel.tsx` 并在 `apps/web/src/pages/ConfigPage.tsx` 新增「AI 预算与监控」页签（支持元→分无浮点误差转换保存 `ai_daily_budget_fen`、`ai_daily_request_limit`、`ai_mask_phone_for_llm`，及只读展示近 30 天 AI 调用、Token 与估算费用明细）；更新 `apps/web/src/lib/format.ts` 补齐全部 M2 审计动作（含 `AI_CHAT_QUERY` 与 `AI_CHAT_QUERIED`、`AI_FORBIDDEN_INTENT_BLOCKED`、`AI_BUDGET_TRIPPED`、`AI_DRAFT_CREATED`、`AI_DRAFT_CONFIRMED`、`AI_DRAFT_DISCARDED`、`AI_ID_CARD_PHOTO_REJECTED`）及目标类型（`AI_ASSISTANT`、`AI_DRAFT`）中文映射。
  5. 自动化测试：在 `apps/web/test/audit-display.unit.test.ts` 补充 M2 审计映射单测，新增 `e2e/tests/t13-ai-assistant-smoke.spec.ts` 覆盖桌面 `1440×900` 与手机 `390×844` 全链路与财务角色隔离。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red 阶段**：先编写 `apps/web/test/audit-display.unit.test.ts`（2 项 M2 审计映射单测）与 `e2e/tests/t13-ai-assistant-smoke.spec.ts`，运行 `pnpm test:unit` 确认 2 项失败（`expected 'AI_CHAT_QUERY' not to be 'AI_CHAT_QUERY'`、`expected 'AI_ASSISTANT' to be 'AI 助手'`）；运行 `pnpm --filter @chamber/e2e exec playwright test tests/t13-ai-assistant-smoke.spec.ts` 确认失败（侧边栏未找到「AI 助手」入口）。
  - **Green 阶段**：实现前端组件、API 封装、路由隔离、规则配置监控页与审计映射后，修复 2 处 TypeScript 联合类型与枚举字面量对齐（`AiBudgetBlockReason` 与 `DuesAssessmentListItemDto`），复跑全部单测、类型检查、构建、集成测试与 E2E 测试全部转绿。
  - **Refactor 阶段**：补充 390px 手机视口下对话提问与规则配置页 AI 预算监控零横向溢出校验，核对所有产物 chunk 体积与零依赖变更。
- 已验证（具体命令与实际结果）：
  - `pnpm test:coverage`：通过，26 个测试文件 / 278 个单元测试全部通过，领域规则覆盖率 Stmts/Branch/Funcs/Lines 均为 100%。
  - `python3 scripts/verify-golden-data.py`：通过，`OK: All 160 Golden Data assertions verified across 10 rule suites (M1: 113 + M2: 47).`。
  - `pnpm lint`：通过（`eslint .` 0 errors / 0 warnings）。
  - `pnpm typecheck`：通过（`domain`、`contracts`、`api`、`web`、`e2e` 全部通过）。
  - `pnpm build`：通过；Web 产物拆包 `AiAssistantPage-*.js` 为 `56.45 kB`（gzip `13.18 kB`），全站最大 JS chunk `index-*.js` 为 `306.59 kB`（严格 `< 500 kB`）。
  - `pnpm check:licenses`：通过（177 生产依赖条目 / 440 总包全部合规）。
  - `pnpm check:secrets`：通过（扫描 243 个仓库文件，0 密钥/明文手机号泄露）。
  - `pnpm test:integration`：通过，真实 PostgreSQL 54331 上 12 个测试文件 / 70 个集成测试全部通过（17.98s）。
  - `pnpm test:e2e`：通过，25/25 端到端测试全部通过（29.4s，含新增 `t13-ai-assistant-smoke.spec.ts`，桌面 `1440×900` 与手机 `390×844` 零横向溢出、零 `pageerror`、零 5xx、页面零原始 UUID）。
- 未验证项及原因：
  - 真实云端大模型（`AI_PROVIDER=openai_compatible` + 真实 `AI_API_KEY`）下的页面联调交互未在本任务单实测（本任务单 E2E 运行在本地确定性 `mock` 模式下，真实模型评测归属后续 T14 T-L6 任务）。
- 涉及的默认口径编号：`DEC-11`、`DEC-20`、`DEC-21`、`DEC-22`、`DEC-23`。
- 共享契约 / 数据迁移 / 依赖变更说明：零 `packages/` 共享契约变更、零 `migrations/` 变更、零第三方依赖新增（`pnpm-lock.yaml` 零变更）。
- 发现但未处理的其他问题：无（注：`apps/web/src/pages/AdminAuditLogsPage.tsx` 列表展示已自动复用 `formatAuditAction`/`formatAuditTargetType` 展示 M2 审计中文名；其顶部筛选 `<select>` 仍仅保留 M1 认证相关固定选项，未擅自修改任务单外 M1 核心页面逻辑）。

## 审核结论（Gemini 总控，2026-12-10）
- Diff 与红线检查：
  - 逐行审阅全部改动与新增前端/E2E 文件（`apps/web/src/{App,pages/AiAssistantPage,pages/ConfigPage,components/AppShell,components/AiConfigPanel,components/ai/*,lib/api-client,lib/format}.ts(x)`、`apps/web/test/audit-display.unit.test.ts` 与 `e2e/tests/t13-ai-assistant-smoke.spec.ts`）。
  - 确认红线全绿：`docs/`、`specs/`、`reviews/`、`migrations/`、Golden Data 与 `pnpm-lock.yaml` 零修改；零新增第三方依赖；`AppShell` 与 `/ai` 路由严格按 `ai:use` 隔离；`AiAssistantPage` 已通过 `React.lazy` 独立拆包（`56.45 kB`），Web 最大 JS chunk 为 `306.59 kB`（远低于 `500 kB` 上限）；表单严格仅提交白名单字段且默认勾选 `attachApprovalFile`（`DEC-22`）；页面可见文案零原始 UUID；M2 审计动作与目标类型全量中文映射（兼容 `AI_CHAT_QUERY` 与 `AI_CHAT_QUERIED`）。
- 独立复算 / 抽查结果：
  - `python3 scripts/verify-golden-data.py`：**PASS**（`160/160`：M1 113 + M2 47）；
  - `pnpm test:coverage`：**PASS**（26 files / 278 tests，`packages/domain` **100%**）；
  - `pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm check:licenses`（177 生产 / 440 全量合规）、`pnpm check:secrets`（243 文件 0 泄露）：全部 **PASS**；
  - `pnpm test:e2e`：**PASS**（25/25，29.2s，覆盖桌面 `1440×900` 与手机 `390×844` 零横向溢出、零 `pageerror`、零 5xx、财务角色隔离及 M1 全量 A01–A15 零回归）。
- 结论：**通过（Gate 2 放行）**。可自动提交并进入收官任务 `T14`。
