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

## 执行记录（编码 Subagent，YYYY-MM-DD）
- 分支 / Commit：
- 改动概要：
- TDD 验证过程（Red → Green 关键记录）：
- 已验证（具体命令与实际结果）：
- 未验证项及原因：
- 涉及的默认口径编号：
- 共享契约 / 数据迁移 / 依赖变更说明：
- 发现但未处理的其他问题：

## 审核结论（Gemini 总控，YYYY-MM-DD）
- Diff 与红线检查：
- 独立复算 / 抽查结果：
- 结论：通过 / 退回返工（附问题清单）
