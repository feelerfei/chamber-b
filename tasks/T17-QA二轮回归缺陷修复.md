# 任务单 T17：QA 二轮回归新发现缺陷修复（BUG-15 & BUG-16）

> **阶段 / 里程碑**：M2（QA 回归收口）
> **状态**：已完成
> **缺陷来源**：[reviews/QA全功能测试与Bug报告-2026-12-11.md](../reviews/QA全功能测试与Bug报告-2026-12-11.md) 第七节（7.2）
> **开发分支**：`dev/m2`（严禁触碰 `main`）

---

## 一、修复范围与验收标准

### 1. BUG-16（Major — 交互功能失效）：`/workbench` 顶部「P1 承诺日已过」指标卡点击筛选
- **目标文件**：`apps/web/src/pages/WorkbenchPage.tsx`（可按需抽取纯函数辅助模块以便单测，或配合组件/E2E 测试）
- **硬性验收标准**：
  1. 新增待催缴列表的优先级筛选状态：`priorityFilter: 'ALL' | 1`（默认 `'ALL'`）；
  2. 点击「P1 承诺日已过」指标卡（`data-testid="wb-kpi-p1"`）：
     - 切换到 `activeTab = 'action'` 并将 `priorityFilter` 置为 `1`；
     - 若当前已在 `activeTab === 'action' && priorityFilter === 1`，再次点击可切回 `priorityFilter = 'ALL'`；
     - 处于 P1 筛选激活态时，为 `wb-kpi-p1` 增加明显的选中高亮边框/底色与 `aria-pressed="true"`；同时 `wb-kpi-action` 仅在 `activeTab === 'action' && priorityFilter === 'ALL'` 时显示选中高亮（并同步 `aria-pressed`），避免两张指标卡同时高亮造成歧义；
  3. 点击「待催缴提醒」指标卡（`data-testid="wb-kpi-action"`）或「待催缴提醒」Tab 时，重置 `priorityFilter = 'ALL'`（切换到 `pending_verify` / `tbd` Tab 或指标卡时亦同步重置为 `'ALL'`，确保切回 `action` Tab 默认展示全量）；
  4. `action` 列表按 `priorityFilter` 过滤渲染：
     - 开启 P1 筛选时，仅渲染 `item.priorityLevel === 1` 的提醒卡片；
     - 开启 P1 筛选时，在列表顶部（`wb-panel-action` 内）展示清晰提示条（`data-testid="wb-p1-filter-banner"`），文案包含「当前仅展示 P1 · 承诺日已过（N 条）」及「查看全部待催缴」清除按钮（`data-testid="wb-clear-priority-filter"`，点击重置 `priorityFilter = 'ALL'`）；
     - 若开启 P1 筛选且 P1 条数为 `0`，给出准确的 P1 空态文案（如「当前年度范围内暂无「P1 · 承诺日已过」待催缴提醒项。」），而非误导性的“暂无待催缴提醒项”；
     - 保证桌面端（`1280×800`）与移动端（`390×844`）无横向溢出。

### 2. BUG-15（Minor）：`/ai` Markdown 渲染器保护掩码手机号（`****`）
- **目标文件**：`apps/web/src/components/ai/SafeMarkdown.tsx`（及按需 `apps/web/src/components/ai/safe-markdown-parser.ts`）
- **硬性验收标准**：
  1. 在 Markdown 行内渲染预处理阶段，对掩码手机号（如 `138****9876`、`139****1111`，正则如 `(?<!\d)(\d{3})\*{4}(\d{4})(?!\d)`）的连续 `****` 进行无冲突占位保护，解析行内语法（行内代码、加粗、斜体）后再完整还原为 `****`；
  2. 覆盖以下全部边界场景且均零错乱、零丢星号：
     - 同一行出现多个掩码手机号（如 `会员手机：138****9876，联系人手机：139****1111`）不会触发跨手机号 `**...**` 加粗吞星号；
     - 掩码手机号与常规加粗/斜体/行内代码同行（如 `**联系方式**：138****9876 / *备用* 139****1111`）；
     - 掩码手机号本身被加粗、斜体或行内代码包裹（如 `**138****9876**`、`` `139****1111` ``）；
     - 掩码手机号出现在无序列表、引用块、GFM 表格单元格中；
     - 原有防 XSS 安全底线（零 `dangerouslySetInnerHTML`，原始 `<script>`/`<img>` 等仍严格转义）保持 100% 不变；
     - 输入中若碰巧包含私有区字符也不会冲突。

---

## 二、TDD 与验证要求

1. **严格 Red → Green → Refactor**：
   - 先为 BUG-15（`apps/web/test/safe-markdown.unit.test.ts`）和 BUG-16（前端单测 + Playwright E2E，如 `e2e/tests/t16-qa-bugfixes.spec.ts` 或新增独立用例）编写能稳定复现缺陷的失败测试，运行确认 **Red**；
   - 再实施最小干净修复，运行确认 **Green**；
   - 不修改任何 Golden Data，不放宽既有断言，不顺手改动无关文件（特别注意不要触碰仓库中无关文件 `docker/ops/README-阿里云测试机部署手册.md`）。
2. **必跑验证门禁**：
   - `pnpm test:unit`（及 `pnpm test:coverage` 确认 `packages/domain` 保持 100%）；
   - `pnpm lint`（0 errors, 0 warnings）；
   - `pnpm typecheck`；
   - `pnpm build`；
   - 相关 Playwright E2E（验证 `wb-kpi-p1` 有 P1 筛选、再点切回、点 `wb-kpi-action` / Tab / 清除按钮恢复全量、P1=0 空态，以及 `/ai` 掩码手机号渲染与防 XSS）。
3. 完成后在本文档末尾按 `AGENTS.md` 第五节格式追加如实执行记录。

---

## 执行记录（编码 Subagent，2026-12-11）
- 分支 / Commit：`dev/m2`（基于 `4106032`，工作区未提交，待总控审核后统一提交）
- 改动概要：
  1. **BUG-16（`/workbench` P1 承诺日已过指标卡筛选）**：
     - 新增纯状态与过滤辅助模块 `apps/web/src/pages/workbench-filter.ts`，定义 `priorityFilter: 'ALL' | 1` 及状态转移函数（`toggleWorkbenchP1Filter`、`selectWorkbenchTab`、`clearWorkbenchPriorityFilter`、`filterWorkbenchActionReminders`、`getWorkbenchActionEmptyMessage` 等）；
     - 更新 `apps/web/src/pages/WorkbenchPage.tsx`：接入 `viewState`（`activeTab` + `priorityFilter`）；点击 `wb-kpi-p1` 切换至 `action` Tab 并开启/关闭 P1 筛选；`wb-kpi-p1` 与 `wb-kpi-action` 互斥高亮并同步 `aria-pressed`；点击 `wb-kpi-action`、三个 Tab 或其他指标卡同步重置 `priorityFilter = 'ALL'`；开启 P1 筛选时在 `wb-panel-action` 顶部展示响应式提示条 `wb-p1-filter-banner`（含「当前仅展示 P1 · 承诺日已过（N 条）」与 `wb-clear-priority-filter` 按钮），P1=0 时展示 P1 专属空态文案。
  2. **BUG-15（`/ai` SafeMarkdown 掩码手机号 `****` 保护）**：
     - 更新 `apps/web/src/components/ai/SafeMarkdown.tsx`：在 `renderInlineMarkdown` 中通过 `MASKED_PHONE_RE`（`/(?<!\d)(\d{3})\*{4}(\d{4})(?!\d)/g`）对掩码手机号的 `****` 执行动态无冲突哨兵占位替换（`createNonCollidingSentinel` 自动避开输入文本中已存在的私有区字符），完成行内语法（行内代码、加粗、斜体）解析后再在各输出文本节点完整还原 `****`，零 `dangerouslySetInnerHTML`，防 XSS 底线保持不变。
  3. **新增自动化测试**：
     - `apps/web/test/safe-markdown.unit.test.ts`：追加 5 条 BUG-15 单测（同行双掩码号、与加粗/斜体/行内代码混排及单号后接斜体、直接包裹在加粗/斜体/行内代码中、列表/引用块/GFM 表格单元格、私有区字符探针防冲突 + XSS 防护）；
     - `apps/web/test/workbench-filter.unit.test.ts`：新增 6 条 BUG-16 纯逻辑单测（初始态、P1 点击激活与再次点击切回、跨 Tab 点击 P1、切换各 Tab/指标卡/清除按钮重置为 ALL、仅保留 `priorityLevel === 1` 过滤、P1 与 ALL 专属空态文案）；
     - `e2e/tests/t17-qa-regression.spec.ts`：新增 2 条 Playwright E2E 回归用例（分别覆盖 BUG-16 全部交互、P1=0 空态及 1280×800 / 390×844 零横向溢出，以及 BUG-15 在 `/ai` 聊天区渲染多种块级/行内掩码手机号与防 XSS）。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red（先写测试确认失败）**：
    - 运行 `pnpm test:unit`：2 个测试文件失败（`safe-markdown.unit.test.ts` 新增 5/5 失败，实测同行双号被误解析为 `138**<strong ...>9876，联系人手机：139</strong>**1111`，加粗包裹被拆分为 `<strong>138</strong><strong>9876</strong>`；`workbench-filter.unit.test.ts` 失败，模块尚未实现）；
    - 运行 `pnpm --dir e2e exec playwright test tests/t17-qa-regression.spec.ts`：2/2 失败（BUG-16 `wb-kpi-action` 缺失 `aria-pressed` 且未筛选；BUG-15 `/ai` 首段实得 `会员手机：138**9876，联系人手机：139**1111`，丢 4 颗星号并误加粗）。
  - **Green（最小实现全部转绿）**：
    - 实现 `SafeMarkdown.tsx`、`workbench-filter.ts`、`WorkbenchPage.tsx` 后复跑全部单测、覆盖率、Lint、Typecheck、Build、Secrets 扫描及 Playwright E2E，新增与既有相关用例全部通过。
- 已验证（具体命令与实际结果）：
  - `pnpm test:unit`（`BypassSandbox: true`，因沙箱拦截本机 `pnpm` shim）：**通过**（30 test files, 349 tests passed）；
  - `pnpm test:coverage`（`BypassSandbox: true`）：**通过**（30 test files, 349 tests passed；`packages/domain` Stmts/Branch/Funcs/Lines 全部 **100%**）；
  - `pnpm lint`（`BypassSandbox: true`）：**通过**（0 errors, 0 warnings）；
  - `pnpm typecheck`（`BypassSandbox: true`）：**通过**（5 workspace packages 全部 0 errors）；
  - `pnpm build`（`BypassSandbox: true`）：**通过**（`@chamber/domain`、`@chamber/contracts`、`@chamber/api`、`@chamber/web` 全部构建成功）；
  - `pnpm check:secrets`（`BypassSandbox: true`）：**通过**（Scanned 265 files, PASS）；
  - `pnpm --dir e2e exec playwright test tests/t17-qa-regression.spec.ts tests/t7-workbench-stats-smoke.spec.ts`（`BypassSandbox: true`）：**通过**（3 passed in 5.8s，T17 两条新用例 + T7 原有工作台 E2E 均通过）。
- 未验证项及原因：
  - 全量 `pnpm test:e2e` 未在本任务内整套执行（仅运行了 `t17-qa-regression.spec.ts`、`t7-workbench-stats-smoke.spec.ts` 及 `t16-qa-bugfixes.spec.ts`）。
- 涉及的默认口径编号：无新增/变更默认口径（沿用既有 `DEC-08` 工作台年度默认口径）。
- 共享契约 / 数据迁移 / 依赖变更说明：无共享契约变更、无数据库迁移、无新增第三方依赖。
- 发现但未处理的其他问题：
  - 单独运行 `pnpm --dir e2e exec playwright test tests/t16-qa-bugfixes.spec.ts` 时，第 3 条用例（`BUG-07, BUG-08, ...`）在全新清空的测试库上因 `/members` 尚无前置测试创建的会员记录，在 `locator('table').getByRole('link', { name: '查看详情' }).first()` 处超时；而第 1 条（`/ai`）和第 2 条（抽屉/审计/会费/用户）均通过。该问题属 `t16-qa-bugfixes.spec.ts` 既有前置数据依赖（整套 E2E 中由字母序靠前的 `a01-a15-acceptance.spec.ts` 造数），不在 T17 任务范围内，未改动。

## 审核结论（Gemini 总控，2026-12-11）
- Diff 与红线检查：
  - 逐行审查 `WorkbenchPage.tsx`、`workbench-filter.ts`、`SafeMarkdown.tsx` 及全部新增单元与 E2E 回归测试，改动精准聚焦于 `BUG-16` 与 `BUG-15`，零范围蔓延；
  - 零新增第三方依赖，开源许可扫描（`pnpm check:licenses`：177 生产 / 440 全量）与密钥脱敏扫描（`pnpm check:secrets`：265 文件 0 告警）均通过；
  - `SafeMarkdown.tsx` 采用动态无冲突哨兵保护 `(?<!\d)(\d{3})\*{4}(\d{4})(?!\d)` 并在全部 JSX 输出节点还原，维持零 `dangerouslySetInnerHTML` 与完整防 XSS 防线；
  - `WorkbenchPage.tsx` + `workbench-filter.ts` 实现 `priorityFilter: 'ALL' | 1` 状态机、`wb-kpi-p1` 与 `wb-kpi-action` 互斥高亮与 `aria-pressed`、跨 Tab/指标卡/清除按钮重置、`wb-p1-filter-banner` 提示条及 `P1 = 0` 准确空态文案，兼顾桌面 `1280×800` 与移动端 `390×844` 零横向溢出；
  - 未修改任何 Golden Data 或既有断言，未触碰无关未跟踪文件 `docker/ops/README-阿里云测试机部署手册.md`。
- 独立复算 / 抽查结果：
  - `pnpm lint`：PASS（0 errors, 0 warnings）；
  - `pnpm typecheck`：PASS（5 个 workspace 包全部通过）；
  - `pnpm test:unit`：PASS（30 test files / 349 tests passed，含新增 11 条 T17 单测）；
  - `pnpm build`：PASS（Web 最大 JS chunk `313.87 kB < 500 kB`）；
  - `pnpm test:e2e`：PASS（**40/40 passed in 53.1s**，覆盖全部 M1 A01–A15、M2 B01–B10、T16 与新增 T17 两条回归用例）；
  - `pnpm check:secrets` & `pnpm check:licenses`：全部 PASS。
- 结论：**通过**（批准提交至 `dev/m2`，严禁合并 `main`）
