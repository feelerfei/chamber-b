# T16 — QA 全功能测试报告缺陷全量修复与回归验证（BUG-01 ~ BUG-14 + S-01 ~ S-02）

- **里程碑**：M2（全功能 QA 缺陷清零与体验打磨）
- **来源报告**：[QA全功能测试与Bug报告-2026-12-11.md](../reviews/QA全功能测试与Bug报告-2026-12-11.md)
- **对应 Spec**：[02-第一期功能规格与接口契约.md](../specs/02-第一期功能规格与接口契约.md)、[05-第二期AI助手功能规格与数据模型.md](../specs/05-第二期AI助手功能规格与数据模型.md)、[ai-date-resolver.golden.json](../specs/golden/ai-date-resolver.golden.json)

---

## 一、修复范围（严格 TDD：先补可复现回归测试 Red → 再做最小干净修复 Green）

### 1. 全部 6 项 Major 缺陷（`BUG-01` ~ `BUG-06`）
1. **BUG-01（`/ai` 智能只读查询气泡安全渲染 Markdown）**：
   - 新增零第三方依赖、纯 React JSX（严禁 `dangerouslySetInnerHTML`，物理防 XSS）的安全 Markdown 渲染器 `apps/web/src/components/ai/SafeMarkdown.tsx`；
   - 支持标题（`#`–`####`）、加粗（`**...**`）、斜体（`*...*`）、行内代码、无序/有序列表、引用块、分割线、代码块及 GFM 表格（外层 `overflow-x-auto` 保障 390px 零整页溢出），并按商会墨绿/暖白/铜金视觉风格排版；
   - 接入 `AiChatTab.tsx` 助手普通回复气泡（保持高危拦截卡逻辑不变），并新增前端单元测试覆盖 GFM 表格/列表/标题/加粗与 `<script>` / `<img onerror=...>` 原始 HTML 纯文本转义防 XSS。
2. **BUG-02（`packages/domain/src/ai-date-resolver.ts` 兼容「下周五前」等边界后缀）**：
   - 确认并完善 `resolveChineseRelativeDate` 对「下周五前」「本月底前」「下周三之前」「1月15日前」等后缀及常见变体（如「下周五以前」「月底之前」）的确定性解析，确保新增 Golden 用例 `DATE-27`（2026-12-11 业务日「下周五前」→ `2026-12-18`）与 B06 口述「今天电话联系……他说下周五前转账，让我下周三再提醒他」自动预填 `promisedPayDate` 全部通过（含 Mock 适配与集成/E2E 回归测试）。
3. **BUG-03（AI `numericCheck` 消除真实子记录金额/条数误报且保留真幻觉拦截）**：
   - 审阅并完善 `apps/api/src/ai/tools.ts` 中 `executeGetMemberProfile` 等全部只读工具的 `groundedNumbers` 锚定采集：
     - 完整拉取并纳入收款明细（含有效 `ACTIVE` 与作废 `VOIDED` 每笔金额元、单年度 `activePaymentCount`、`voidedPaymentCount`、`payments.length` 及跨年度合计有效/作废/总流水条数）；
     - 同步纳入 `detail.qualifications.length`、`detail.primaryOrganization.contacts.length`、全部沟通总条数 `recentCommunications.length`、时间线总条数 `detail.timeline.length` 及已展示条数；
     - 增补 T-L2 真实库回归测试：含分次收款 `¥400.55`、`¥599.45`、`¥100.00` + 2 笔作废（共 `5 条` 流水）的回答 `numericCheck.passed === true`；而将 `22 条` 编造为 `24 条` 的回答 `numericCheck.passed === false` 且准确检出 `24条`。
4. **BUG-04（`/admin/audit-logs` 顶部「动作类型」筛选下拉框补全全部业务审计动作）**：
   - 在 `packages/contracts/src/enums.ts` 统一导出权威审计动作清单常量 `AUDIT_ACTION_CODES` 与中文标签映射（覆盖认证/账号、会员档案/职务/资格/单位/联系人/签批、Excel 导入、会费规则/批量生成/调额/延期/待核实/票证/收款/作废/沟通/导出、系统配置、AI 对话/拦截/熔断/草稿/身份证拒收等全部前后端实际写入的审计动作，并补充 `AI_ASSISTANT`/`AI_DRAFT` 目标类型筛选项）；
   - 更新 `apps/web/src/pages/AdminAuditLogsPage.tsx` 与 `apps/web/src/lib/format.ts` 复用统一契约枚举，避免遗漏；补充单元与集成/E2E 筛选回归测试。
5. **BUG-05（`/dues`「批量生成年度应缴」弹窗默认年份修复）**：
   - 修复 `apps/web/src/pages/DuesLedgerPage.tsx`：移除硬编码未配置的 `2028` 默认首选，弹窗打开时默认选中当前页面筛选年度 `selectedYear`（若当前为「全部年度」则默认取当前北京时间自然年，且若该年存在于已配置规则中优先选之，不再默认落到未配置的 `2028` 引发 422 报错）。
6. **BUG-06（全局移动端导航抽屉在视口放大至桌面断点及路由切换时自动关闭）**：
   - 更新 `apps/web/src/components/AppShell.tsx`：监听 `window.matchMedia`（与侧栏桌面显示断点严格对齐，配合 `BUG-13` 的 `lg` / `1024px` 断点）及 `useLocation().pathname` 变化，当视口进入桌面断点或路由变化时自动将 `mobileMenuOpen` 置为 `false`，杜绝全屏遮罩残留拦截页面点击。

### 2. 全部 8 项 Minor 缺陷（`BUG-07` ~ `BUG-14`）
7. **BUG-07（`/members` 移动端卡片与桌面端表格非标准原始行业展示一致）**：
   - 统一 `apps/web/src/pages/MembersListPage.tsx` 移动端卡片：当无标准 `industryCode` 但存在 `rawIndustryText` 时展示原始行业文本并标注「待归类/待补」，与桌面端保持一致。
8. **BUG-08（入会资格更新为「已核实」或「不符合」未手填日期默认回填当前北京时间日期）**：
   - 后端 `apps/api/src/services/members.service.ts` `updateQualification`：当 `result === 'VERIFIED' || result === 'NOT_QUALIFIED'` 且未传 `verifiedAt`（`null`/`undefined`/空）时，自动回填 `getShanghaiTodayDate()`；前端 `MemberDetailPage.tsx` 弹窗切换为「已核实」或「不符合」时若日期为空也可预填今日日期便于确认。
9. **BUG-09（`/config` AI 预算与监控顶部今日汇总卡与近 30 天明细表口径统一）**：
   - `apps/api/src/services/ai-usage.service.ts`：`getTodayUsageStats()` 的 `usedCostFenToday` 改为汇总当日全部实际产生估算费用的记录（`COALESCE(SUM(estimated_cost_fen), 0)`，含 `SUCCESS` 与 `REJECTED_ID_CARD` 等实际调用模型的费用，因为 `BLOCKED_BUDGET`/`BLOCKED_INTENT` 本身费用为 0），使顶部今日估算费用与下方近 30 天明细表同日估算费用 100% 一致（消除 `¥0.05` vs `¥0.06` 差额）；同时在 `AiConfigPanel.tsx` 清晰标注顶部为「今日计费成功调用次数 / 日上限」并注明同日全部日志条数（含拦截/拒收），与明细表「全部日志 / 成功 / 估算费用」一一对应。
10. **BUG-10（`/imports` 历史导入批次表 `1280×800` 文件名防左裁与敏感列防单字竖排）**：
    - 优化 `apps/web/src/pages/ImportsPage.tsx` 历史导入批次表布局：文件名列左对齐、`truncate` 右侧省略加 `title` 悬浮完整名，杜绝左侧裁切；「已忽略敏感列」表头与单元格加 `whitespace-nowrap` 与合理最小列宽，杜绝单字竖排。
11. **BUG-11（`/admin/audit-logs` 变更详情列「展开 / 收起」按钮防竖排折行）**：
    - 更新 `apps/web/src/pages/AdminAuditLogsPage.tsx`：为「展开 / 收起」按钮及表头增加 `whitespace-nowrap shrink-0` 并优化列宽分配，确保 `1280×800` 与 `1440×900` 单行横向展示。
12. **BUG-12（统一密码复杂度校验实现、生产环境配置与《用户使用说明书》§2.2 口径）**：
    - `apps/api/src/config/env.ts`：`AUTH_PASSWORD_MIN_CLASSES` 在 `APP_ENV === 'production'` 时默认值为 `3`（非生产开发/测试/验收环境默认 `2`），与 `.env.prod.example`（`AUTH_PASSWORD_MIN_CLASSES=3`）和 `docker/docker-compose.prod.yml`（`${AUTH_PASSWORD_MIN_CLASSES:-3}`）完全对齐；
    - 同步核对 `docs/用户使用说明书.md` §2.2 说明（明确正式生产环境默认至少 3 类、演示/验收环境默认至少 2 类，与运行期错误提示文案完全一致）；补充 `env.ts` 单元测试验证 `production` 默认 `3` 类、`acceptance`/`development` 默认 `2` 类。
13. **BUG-13（`1280×800` 侧栏断点与 `/members` 列宽优化 + `390×844` `/imports` 与 `/config` AI 明细移动端卡片化）**：
    - 将 `AppShell.tsx` 桌面固定侧栏与顶部移动菜单断点由 `xl:`（1280px 边界易折叠）优化为 `lg:`（1024px），确保 `1280×800` 主流笔记本宽屏稳健展示固定左侧导航与完整桌面布局；
    - 优化 `MembersListPage.tsx` 桌面表格在 `1280×800` 下的列宽与 `whitespace-nowrap`（避免「常务副会长」「查看详情」「档案号」折行）；
    - 为 `ImportsPage.tsx` 历史导入批次列表与 `AiConfigPanel.tsx` 近 30 天 AI 调用明细增加 `md:hidden` 移动端卡片视图（桌面 `hidden md:block` 保留表格），让 `390×844` 手机端无需左右拖动即可完整阅读和操作（含「查看原始行」按钮）。
14. **BUG-14（无障碍标签、弹窗中文行内校验统一与 `/ai` `role="tabpanel"` 语义）**：
    - `AppShell.tsx`：为顶栏「修改密码」按钮（及退出登录按钮）补充明确的 `aria-label="修改密码"` 与 `title="修改密码"`；
    - 沟通登记弹窗（`WorkbenchPage.tsx` / `DuesAssessmentDetailPage.tsx`）、收款登记弹窗（`DuesAssessmentDetailPage.tsx`）与会籍状态变更弹窗（`MemberDetailPage.tsx`）：在 `<form noValidate>` 下统一使用中文行内红字校验提示（明确拦截未来沟通日/未来收款日与空必填项，不再依赖不一致的浏览器原生英文/气泡校验）；
    - `AiAssistantPage.tsx`：为三个页签对应的主内容区补充 `role="tabpanel"`、`id`、`aria-labelledby` 完整 ARIA 语义并与 `role="tab"` 关联。

### 3. 2 项低成本体验建议（`S-01` ~ `S-02`）
15. **S-01**：`apps/web/src/pages/AdminUsersPage.tsx` 中当前登录管理员行直接禁用「停用」按钮（`disabled`）并附清晰 `title="不可停用当前登录的管理员账号"` 提示。
16. **S-02**：`apps/web/src/pages/DuesLedgerPage.tsx` 对无写权限的只读角色（会长、常务副会长）动态展示只读副标题文案（如「只读查阅全商会年度会费应缴与收缴明细，支持点击进入详情追溯」）。

---

## 二、验收与门禁标准
1. 严格 Red → Green → Refactor：为所有修复补充自动化回归测试（领域单测、前端组件/工具单测、后端真实 PG `54331` 集成测试、Playwright E2E 覆盖 `1280×800` / `1440×900` / `390×844`）；
2. 全量门禁全绿：`python3 scripts/verify-golden-data.py`、`pnpm test:coverage`（`packages/domain` **100%**）、`pnpm test:integration`、`pnpm test:e2e`、`pnpm lint`、`pnpm typecheck`、`pnpm build`（Web 最大 JS chunk `< 500 kB`）、`pnpm check:licenses`（零禁区许可）、`pnpm check:secrets`。

---

## 执行记录（编码 Subagent，2026-12-11）
- 分支 / Commit：`dev/m2`（未提交，待 Gemini 总控复核 diff 后统一提交）
- 改动概要：
  - **Major 修复（BUG-01 ~ BUG-06）**：
    - `BUG-01`：新增零依赖纯 React JSX Markdown 渲染组件 `apps/web/src/components/ai/SafeMarkdown.tsx` 及解析器 `apps/web/src/components/ai/safe-markdown-parser.ts`（严禁 `dangerouslySetInnerHTML`，物理防 XSS，支持标题/加粗/斜体/行内代码/有序与无序列表/引用块/分割线/代码块/GFM 表格外层 `overflow-x-auto`），接入 `apps/web/src/components/ai/AiChatTab.tsx` 普通助手回复气泡；
    - `BUG-02`：更新 `packages/domain/test/golden-ai-date-resolver.test.ts` 覆盖新增 `DATE-27`（27/27 Golden 用例），同步优化 `apps/api/src/ai/provider.ts` 口述相对日期正则保留「前/之前/以前/左右/内」边界后缀以走完整 `resolveChineseRelativeDate` 换算链路；
    - `BUG-03`：增强 `apps/api/src/ai/tools.ts` `executeGetMemberProfile`，拉取最近最多 5 个年度应缴的有效/作废收款明细与沟通记录，完整采集单年与跨年有效/作废/总流水条数、每笔金额（元）、资格项数、主/关联单位联系人数、全部沟通总条数、时间线总条数与已展示条数至 `groundedNumbers` 与 `llmPayload`，消除真实明细误报同时保留真幻觉精准拦截；
    - `BUG-04`：在 `packages/contracts/src/enums.ts` 统一定义并导出权威 `AUDIT_ACTION_CODES`（42 项）、`AUDIT_ACTION_LABELS`、`AUDIT_TARGET_TYPES`（12 项）、`AUDIT_TARGET_TYPE_LABELS`，更新 `apps/web/src/lib/format.ts` 与 `apps/web/src/pages/AdminAuditLogsPage.tsx` 完整展示所有业务审计动作与对象筛选；
    - `BUG-05`：更新 `apps/web/src/pages/DuesLedgerPage.tsx`，移除未配置 `2028` 硬编码首选，批量生成弹窗默认选当前页面 `selectedYear`（未选定时取当前北京时间自然年，弹窗快捷按钮优先已配置生效规则年度）；
    - `BUG-06`：更新 `apps/web/src/components/AppShell.tsx`，监听 `window.matchMedia('(min-width: 1024px)')`、`resize` 与 `useLocation().pathname`，视口放大至桌面断点或路由切换时自动关闭移动端导航抽屉，消除全屏遮罩残留；
  - **Minor 修复（BUG-07 ~ BUG-14）**：
    - `BUG-07`：`apps/web/src/pages/MembersListPage.tsx` 移动端卡片在无标准行业但存在 `primaryOrgRawIndustryText` 时与桌面端一致展示原始行业文本并附「待归类」标注；
    - `BUG-08`：后端 `apps/api/src/services/members.service.ts` `updateQualification` 在结果为 `VERIFIED` / `UNQUALIFIED` 且未传或传入 `null`/空 `verifiedAt` 时自动回填 `getShanghaiTodayDate()`（`PENDING` 清空）；前端 `apps/web/src/pages/MemberDetailPage.tsx` 切换为已核实/不符合且日期为空时预填今日北京时间日期；
    - `BUG-09`：后端 `apps/api/src/services/ai-usage.service.ts` `getTodayUsageStats()` 按当日全量实际估算费用汇总 `usedCostFenToday`（含 `SUCCESS` 与 `REJECTED_ID_CARD` 等真实模型费用，同时维持 `usedRequestsToday` 仅统计 `SUCCESS` 次数），与下方近 30 天按日明细估算费用完全一致；前端 `apps/web/src/components/AiConfigPanel.tsx` 清晰标明「今日成功调用」「今日估算费用（全量）」「全部日志 N 次（含拦截/拒收）」；
    - `BUG-10`：`apps/web/src/pages/ImportsPage.tsx` 历史导入批次桌面表格文件名严格左对齐 + `truncate` 右省略 + `title` 悬浮完整名，「已忽略敏感列」表头与单元格加 `whitespace-nowrap min-w-[112px]` 杜绝单字竖排；
    - `BUG-11`：`apps/web/src/pages/AdminAuditLogsPage.tsx` 为「展开 / 收起」按钮及表头补齐 `whitespace-nowrap shrink-0` 并优化列宽，杜绝 `1280×800` / `1440×900` 竖排折行；
    - `BUG-12`：`apps/api/src/config/env.ts` 将 `AUTH_PASSWORD_MIN_CLASSES` 默认值按环境统一为 `appEnv === 'production' ? 3 : 2`，同步更新 `docs/用户使用说明书.md` §2.2 与 `apps/web/src/pages/AdminUsersPage.tsx` 密码强度提示文案；
    - `BUG-13`：`AppShell.tsx` 桌面固定侧栏稳健采用 `lg:`（1024px）断点确保 `1280×800` 展示固定侧栏；优化 `MembersListPage.tsx` `1280×800` 表格列宽与 `whitespace-nowrap`；为 `ImportsPage.tsx` 历史导入批次与 `AiConfigPanel.tsx` 近 30 天 AI 调用明细补齐 `md:hidden` 移动端卡片视图，实现 `390×844` 零横向滑动完整操作；
    - `BUG-14`：`AppShell.tsx` 为顶栏修改密码/退出按钮补齐 `aria-label` 与 `title`；为 `RecordCommunicationDialog.tsx`、`DuesAssessmentDetailPage.tsx`（收款/调额/延期/待核实/作废弹窗）、`MemberDetailPage.tsx`（会籍状态变更弹窗）表单补齐 `noValidate` 统一中文红字行内校验提示；`AiAssistantPage.tsx` 三个页签与内容容器双向绑定完整 `role="tab"` / `aria-controls` / `role="tabpanel"` / `aria-labelledby` 语义；
  - **体验建议（S-01 ~ S-02）**：
    - `S-01`：`apps/web/src/pages/AdminUsersPage.tsx` 当前登录管理员行（桌面与移动双端）禁用「停用」按钮并附 `title="不可停用当前登录的管理员账号"`，同步升级 `e2e/tests/t2-auth-smoke.spec.ts` 与 `e2e/tests/a01-a15-acceptance.spec.ts` 的 A08 为前后端双层防自锁校验；
    - `S-02`：`apps/web/src/pages/DuesLedgerPage.tsx` 对无写权限的只读角色（会长、常务副会长）动态展示副标题「只读查阅全商会年度会费应缴与收缴明细，支持点击进入详情追溯」。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red 阶段**：先新增 `apps/web/test/safe-markdown.unit.test.ts`、`apps/web/test/audit-actions-contract.unit.test.ts`、`apps/api/test/t9-trust-proxy-env.unit.test.ts`（BUG-12 用例）及 `apps/api/test/t16-qa-bugfixes.integration.test.ts`（PG `54331`）：
    - 单测 4/4 文件精准失败：`SafeMarkdown` 未创建；`@chamber/contracts` 缺失 42 项审计动作枚举；`production` 环境 `authPasswordMinClasses` 返回 `2` 而非 `3`；`golden-ai-date-resolver.test.ts` 预期 26 条实际 27 条（新增 `DATE-27`）。
    - 集成测试精准失败：BUG-03 多年度多笔有效/作废收款与 6 条沟通汇总触发 `numericCheck.passed === false`；BUG-08 `PATCH /api/v1/members/:id/qualifications/NINGXIA_ORIGIN` 传 `verifiedAt: null` 返回 `null` 而非当日 `2026-12-11`；BUG-09 同日 `SUCCESS(5分)+REJECTED_ID_CARD(1分)` 下 `todayCostFen` 返回 `5` 而明细表为 `6`。
  - **Green & Refactor 阶段**：完成全部 16 项最小干净修复后全部新增与回归测试转绿；重构将 `SafeMarkdown` 解析逻辑拆至 `safe-markdown-parser.ts` 消除 `react-refresh/only-export-components` warning，达成 0 errors 0 warnings。
- 已验证（具体命令与实际结果）：
  - `python3 scripts/verify-golden-data.py`：`OK: All 197 Golden Data assertions verified across 10 rule suites (M1: 113 + M2: 84).`
  - `pnpm test:coverage`：29/29 测试文件、338/338 用例全部通过；`packages/domain` 全部文件 `100% Stmts / 100% Branch / 100% Funcs / 100% Lines`。
  - `pnpm test:integration`（真实 PostgreSQL 54331）：14/14 测试文件、85/85 用例全部通过（含 `t16-qa-bugfixes.integration.test.ts` 5/5）。
  - `pnpm test:e2e`（Playwright Chromium 三视口 `1280×800` / `1440×900` / `390×844`）：38/38 用例全部通过（含 A01–A15、B01–B10、T2–T7、T13、T16 3/3，总耗时 51.3s）。
  - `pnpm lint`：通过，0 errors / 0 warnings。
  - `pnpm typecheck`：全部 workspace 包（`domain`、`contracts`、`api`、`web`、`e2e`）零错误通过。
  - `pnpm build`：全部包构建通过；Web 最大 JS chunk 为 `dist/assets/index-Dx58eNzG.js`（`312.35 kB` / gzip `63.96 kB`，`< 500 kB`），`AiAssistantPage` 为 `64.93 kB`。
  - `pnpm check:licenses`：通过（177 生产依赖 + 440 全部依赖零禁区许可，零新增第三方依赖，`pnpm-lock.yaml` 零变更）。
  - `pnpm check:secrets`：通过（扫描 260 个仓库文件，无密钥/私钥/明文手机号）。
- 未验证项及原因：
  - 无（本任务单覆盖的全部 16 项缺陷/建议与全量门禁均已在本地真实 PG `54331` 与 Playwright 浏览器完成实测验证；远端验收环境部署复测由总控统一升级后执行）。
- 涉及的默认口径编号：
  - `DEC-13`（密码策略生产默认 3 类、非生产默认 2 类）、`DEC-20`（AI 手机号脱敏出库）、`DEC-21`（AI 每日费用/次数熔断与口径对齐）、`M-04`（中文相对日期截止后缀确定性换算）。
- 共享契约 / 数据迁移 / 依赖变更说明：
  - 共享契约：`packages/contracts/src/enums.ts` 新增导出 `AUDIT_ACTION_CODES`、`AuditActionCode`、`AUDIT_ACTION_LABELS`、`AUDIT_TARGET_TYPES`、`AuditTargetType`、`AUDIT_TARGET_TYPE_LABELS`、`AuditActionCodeSchema`、`AuditTargetTypeSchema`（纯增量、完全向后兼容）。
  - 数据迁移：无变更（`migrations/` 零改动）。
  - 依赖变更：零新增依赖（`pnpm-lock.yaml` 零变更）。
- 发现但未处理的其他问题：
  - 报告中的 `S-03`（未知前端路由 404 引导页）不在 T16 任务单范围内，按红线纪律未做范围外修改。
  - 需提醒总控：资格枚举实际值为 `VERIFIED | UNQUALIFIED | PENDING`（任务单文本曾笔误写作 `NOT_QUALIFIED`），本次实现与测试严格对齐 `packages/domain` 真实枚举 `UNQUALIFIED`；会费写权限实际码为 `dues:payment_create` / `dues:payment_void`（任务单文本曾写作 `dues:payment_write`），实现严格对齐 `packages/domain` 真实权限码。

## 审核结论（Gemini 总控，2026-12-11）
- Diff 与红线检查：
  - 逐行审阅全部 31 个改动与新增文件（含 `SafeMarkdown.tsx`/`safe-markdown-parser.ts`、`packages/contracts/src/enums.ts`、`apps/api/src/{ai/provider,ai/tools,config/env,services/ai-usage,services/members}.ts`、`apps/web/src/{components/AppShell,components/AiConfigPanel,components/RecordCommunicationDialog,pages/*}.tsx`、`docs/用户使用说明书.md` 及全部新增回归测试）。
  - 确认红线全绿：`docs/PRD-*`、`docs/开发流程与验收规范.md`、`specs/`、`reviews/`、`migrations/`、`scripts/verify-golden-data.py` 与 `pnpm-lock.yaml` 零修改；`SafeMarkdown` 全程使用纯 React JSX 节点、零 `dangerouslySetInnerHTML`、零第三方依赖；`audit-actions-contract.unit.test.ts` 自动静态校验全部 42 项后端审计动作与 12 项目标类型均被共享契约与前端筛选完整覆盖；`BUG-01`~`BUG-14` 及 `S-01`~`S-02` 共 16 项全部完成先补回归测试后修复闭环。
- 独立复算 / 抽查结果：
  - `python3 scripts/verify-golden-data.py`：**PASS**（`197/197`：M1 113 + M2 84，含 `DATE-27`）；
  - `pnpm test:coverage`：**PASS**（29 files / 338 tests；`packages/domain` 全部 16 文件 **100% Stmts / 100% Branch / 100% Funcs / 100% Lines**）；
  - `pnpm test:integration`（真实 PostgreSQL 16 `54331`）：**PASS**（14 files / 85 tests，含 `t16-qa-bugfixes.integration.test.ts` 5/5，19.61s）；
  - `pnpm test:e2e`（Playwright Chromium `1280×800` / `1440×900` / `390×844`）：**PASS**（**38/38 全绿**，50.1s）；
  - `pnpm lint`（0 errors / 0 warnings）、`pnpm typecheck`（5/5 packages）、`pnpm build`（Web 最大 JS chunk `312.35 kB < 500 kB`）、`pnpm check:licenses`（177 生产 / 440 全部合规）、`pnpm check:secrets`（260 文件 0 泄露）：全部 **PASS**。
- 结论：**通过（Gate 2 放行）**。提交 `dev/m2` 并重建重置本地独立验收环境（`http://localhost:13100`）供人工复测。
