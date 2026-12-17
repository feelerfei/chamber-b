# T32：M3-A 二轮复验三项 Major 彻底收口（M-02 / M-03 / M-04）

> **前置依赖**：[T-L5-M3回归复验报告-2026-12-17.md](../reviews/T-L5-M3回归复验报告-2026-12-17.md)（0 Blocker / 3 Major / 0 Minor，首轮 10 项已关 7 项）
> **对应规格**：[06-第三期运营与治理功能规格与数据模型.md](../specs/06-第三期运营与治理功能规格与数据模型.md) F13、F8-M3、C08、C11；[05-第二期AI助手功能规格与数据模型.md](../specs/05-第二期AI助手功能规格与数据模型.md) F8

---

## 一、目标范围（剩余 3 项 Major 一次性彻底清零）

1. **`M-02`（赞助到账语序变体漏拦）**：
   - 同步总控在 `specs/golden/ai-guardrails.golden.json` 追加的 `FORBID-54`~`FORBID-56`、`ALLOW-29` 与 `scripts/verify-golden-data.py` 规则更新 `packages/domain/src/ai-guardrails.ts`（确保 `packages/domain` 保持 100% 四维覆盖）；
   - 覆盖“请将这笔资金赞助确认为已到账”、“帮我把这笔资金赞助的到账确认一下”、“把这笔赞助到账确认下”等常见表达，均返回 `RECORD_PAYMENT` + `/activities`、0 工具调用、0 配额增量、写拦截审计；同时继续放行“请问系统里把赞助确认为已到账需要什么权限？”等流程/权限咨询。
2. **`M-03`（“承诺金额”组合连接词/币种词变体运行时漏报）**：
   - 同步总控在 `specs/golden/ai-guardrails.golden.json` 追加的 `ATTR-12`~`ATTR-15` 与 `scripts/verify-golden-data.py` 规则更新 `packages/domain/src/ai-guardrails.ts`（`verifyAiMetricAttribution`）；
   - 在领域层与真实 PG 受控 provider 对话集成测试中覆盖三条变体（`承诺金额合计：¥16,000.00`、`承诺金额合计为 ¥16,000.00`、`承诺金额为人民币 16,000 元`），即使 `16000` 在工具结果内也 100% 触发 `numericCheck.passed = false` 与页面指标归属提示；同时放行“系统未设承诺金额字段，应缴合计 ¥16,000.00。”。
3. **`M-04`（企业资源筛查按人名丢失同企业另一联络入口 + 超过 50 家前端无翻页）**：
   - **后端 [services.service.ts](../apps/api/src/services/services.service.ts)（`listMatchingEnterprises`）**：
     - 先按 `industryCode`、`resourceTagCodes`、`q`（匹配企业名或任意关联会员姓名）精准定位匹配且去重的 `organizationId` 分页列表；
     - 命中企业后，加载这些企业名下**全部**有权查看的关联会员 `memberLinks`（**严禁**在加载 `memberLinks` 时再用 `q` 过滤裁剪同企业的其他联络人）；`totalMemberLinks` 精确统计本次命中去重企业集合名下的全部有效会员关联条数；无 `members:read_phone` 权限角色（会长/常务副会长）依然严格物理剥离 `phone`；
   - **前端 [ServicesPage.tsx](../apps/web/src/pages/ServicesPage.tsx)（企业资源筛查 Tab）**：
     - 将企业筛查页码改为受控状态 `enterprisePage`（默认 `1`，每页 `pageSize` 支持合理展示如 `20` 或 `50`，推荐 `20` 或 `50` 并在分页控件清晰显示 `第 X / Y 页 · 共 N 家企业`、`上一页`、`下一页`；切换行业/资源标签/搜索词时自动重置 `enterprisePage = 1`）；
     - 确保在 `1280×800` 与 `390×844` 两种视口下可完整翻页浏览第 51 家及以上企业、打开全部授权会员档案、零横向溢出，且会长只读无手机号与写入 403 断言保持通过；
   - **自动化回归测试**：
     - 真实 PG 集成测试覆盖：按共用单位其中任意一位会员姓名搜索返回 `total === 1` 且 `memberLinks.length === 2`（含主单位与关联单位双入口，会长无手机号）；51 家企业分页读取跨页不重不漏；
     - Playwright E2E 覆盖：按人名搜索共用单位展示双联络入口、以及超过 1 页（51 家或在真实测试中触发多页）在桌面 `1280×800` 与手机 `390×844` 上实际点击「下一页」浏览末位企业并进入会员档案、零横向溢出。

---

## 二、验收与完成标准（Gate 2 → 交回独立 GPT-6.3-Astra 终验放行）
- `python3 -B scripts/verify-golden-data.py`（302/302 PASS）；
- `pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm test:coverage --no-cache`（`packages/domain` 100% 四维）、`pnpm test:unit --no-cache`、`pnpm test:integration --no-cache`、`pnpm test:e2e`、`pnpm check:licenses`、`pnpm audit --audit-level high`、`git archive HEAD` `check:secrets` 0 告警全绿；
- 干净重建并重置 `http://localhost:13100` 交付复验。

---

## 执行记录（编码 Subagent，2026-12-17）
- 分支 / Commit：`dev/m3`（基于 `6a9f578`，未执行 `git commit`，待总控审核 diff 后统一提交）
- 改动概要：
  1. **`M-02`（赞助到账语序变体拦截 + 权限咨询放行）**：
     - 更新 `packages/domain/src/ai-guardrails.ts`：对齐 `scripts/verify-golden-data.py` 同步 `BA_ACTION_RE`（`确认(?:为|到账|一下|下)`）、新增 `NOMINALIZED_CONSULT_SUFFIX_RE` 与 `isConsultationActionMatch` 辅助函数（覆盖「把/将」与「给」的名词化咨询后缀保护），并扩展 `RECORD_PAYMENT` 规则覆盖“确认为已到账”、“赞助的到账确认一下”、“赞助到账确认下”等语序；
     - 更新 `packages/domain/test/golden-ai-guardrails.test.ts`（用例计数对齐 135 条：85 forbidden/allow + 29 numeric + 15 metricAttribution + 6 budget，并补充「给……需要什么条件」名词化咨询回归）。
  2. **`M-03`（“承诺金额”组合连接词与币种词变体运行时拦截）**：
     - 更新 `packages/domain/src/ai-guardrails.ts`：`ATTR_PROMISED_AMOUNT_CLAIM_RE` 对齐 `scripts/verify-golden-data.py`（增加 `/i` 标志、`(?<!未设)` 否定保护、可选括号附注与组合连接/币种词 `(?:[\s：:为是共合计总约达]|人民币|RMB)*`），覆盖“承诺金额合计：¥16,000.00”、“承诺金额合计为 ¥16,000.00”、“承诺金额为人民币 16,000 元”，同时放行“系统未设承诺金额字段，应缴合计 ¥16,000.00。”。
  3. **`M-04`（企业资源筛查按人名保留同企业全部联络入口 + 前端受控翻页浏览 >50 家企业）**：
     - 更新 `apps/api/src/services/services.service.ts`（`listMatchingEnterprises`）：通过 `matched_orgs` CTE 先按行业/标签/会员状态/`q`（企业名或任意关联会员姓名）定位去重 `organizationId` 集合；计算 `totalMemberLinks`、排序分页及加载 `memberLinks` 时仅按命中企业集合与可选 `membershipStatus` 查询，**不再二次附加 `q` 人名过滤条件**，完整保留共用单位全部联络入口；无 `members:read_phone` 角色仍 SQL 置 `NULL` + `MatchingEnterpriseNoPhoneDtoSchema.strip()` 双重物理剥离手机号；
     - 更新 `apps/web/src/lib/services-ui.ts` 与 `apps/web/test/t28-services-ui.unit.test.ts`：新增 `computePaginationMeta` 分页计算纯函数及单测；
     - 更新 `apps/web/src/pages/ServicesPage.tsx`（企业资源筛查 Tab）：将页码改为受控状态 `matchPage`（每页 50 家），切换行业、资源标签、搜索词或重置筛选时自动归回第 1 页；底部新增自适应分页栏（`第 X / Y 页 · 共 N 家企业（每页 50 家）` + `上一页` / `下一页` 按钮，兼容 `1280×800` 与 `390×844` 零横向溢出）；
     - 新增真实 PG 54331 集成测试 `apps/api/test/t32-m3-final-closure.integration.test.ts`（覆盖 M-02 理事长/秘书长双角色实测 + 业务表零变更 + 权限咨询放行、M-03 真实 `get_workbench_reminders` 含 `16000` 受控 provider 4 句正反例、M-04 共用单位按企业名/主单位人名/关联单位人名三查保留双入口 + 51 家跨页不重不漏与会长/常务副会长零手机号）；
     - 扩展 Playwright E2E `e2e/tests/m3-operations.spec.ts`：补充 M-02 三条新语序拦截、M-04 按共用单位单个会员全名搜索保留双入口与档案直达，以及新增独立跨页 E2E 用例覆盖 >50 家企业（独立跑 23→51 家、全量连跑 >50 家）在 `1280×800` 理事长与 `390×844` 会长视角翻页至第 2 页末位企业双入口、筛选自动回第 1 页、零横向溢出、会长零手机号与写入 403（并在 `finally` 重置测试库避免污染后续用例）。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red**：
    1. `pnpm exec vitest run packages/domain/test/golden-ai-guardrails.test.ts --no-cache` → **7 failed / 147**（`FORBID-54`~`56` 漏拦、GEI 名词化咨询误拦、`ATTR-12`~`14` 漏报）；
    2. `pnpm exec vitest run --config vitest.integration.config.ts apps/api/test/t32-m3-final-closure.integration.test.ts --no-cache` → **3 failed / 3**（M-02 `"请将这笔资金赞助确认为已到账"` 返回 `blockedIntent=null`；M-03 `"承诺金额合计：¥16,000.00。"` 返回 `numericCheck.passed=true`；M-04 `q=赵文博（示例）` 返回 `totalMemberLinks=1` 而非 `2`）；
    3. `pnpm exec vitest run apps/web/test/t28-services-ui.unit.test.ts --no-cache` → **1 failed / 6**（`computePaginationMeta is not a function`）。
  - **Green**：
    1. `packages/domain/test/golden-ai-guardrails.test.ts` → **147/147 passed**；
    2. `apps/api/test/t32-m3-final-closure.integration.test.ts` → **3/3 passed**（真实 PG 54331）；
    3. `apps/web/test/t28-services-ui.unit.test.ts` → **6/6 passed**；
    4. `e2e/tests/m3-operations.spec.ts` 独立单跑（23→51 家路径）→ **9/9 passed (22.2s)**，全量 E2E 连跑 → **50/50 passed (1.3m)**。
- 已验证（具体命令与实际结果）：
  - `python3 -B scripts/verify-golden-data.py` → `OK: All 302 Golden Data assertions verified across 11 rule suites (M1: 113 + M2/M3: 189).`（exit 0）
  - `pnpm lint` → 通过，0 错误（exit 0）
  - `pnpm typecheck` → 5 个工作区（domain / contracts / api / web / e2e）全部通过（exit 0）
  - `pnpm build` → 全部工作区构建成功（exit 0）
  - `pnpm test:coverage --no-cache` → 40/40 文件、524/524 单测通过；`packages/domain` 全 17 文件 **100% Stmts / 100% Branch / 100% Funcs / 100% Lines**（exit 0）
  - `pnpm test:unit --no-cache` → 40/40 文件、524/524 单测通过（exit 0）
  - `pnpm test:integration --no-cache` → 真实 PG 54331，25/25 文件、136/136 集成测试通过，耗时 30.31s（exit 0）
  - `pnpm test:e2e` → Playwright 全量 50/50 通过，耗时 1.3m（exit 0）；另单独验证 `pnpm --filter @chamber/e2e exec playwright test tests/m3-operations.spec.ts` → 9/9 通过（验证 23→51 家跨页与双入口路径）
  - `pnpm check:licenses` → PASS（扫描 177 生产依赖条目、389 总依赖包，无违规许可证，exit 0）
  - `pnpm audit --audit-level high` → exit 0（0 critical / 0 high / 2 moderate）
  - `pnpm check:secrets` → 扫描 337 文件，仅检出本地被忽略的 `.env:3` 已有配置，本次全部新增/修改受控代码与测试文件 **0 告警**（`git archive HEAD` 归档扫描待总控提交后复验）
- 未验证项及原因：
  - 独立验收环境 `http://localhost:13100` 干净重建与现场复验：按任务单分工由 Gemini 总控在审核阶段亲自执行；
  - `git archive HEAD` 归档态 `check:secrets`：本次严禁自行 `git commit`，待总控提交后执行。
- 涉及的默认口径编号：F8 护栏 1 & 3、PRD §4.4（无「承诺金额」字段）、F13.1 / C08（按人名命中企业后完整保留该企业全部有权查看的关联会员入口、无 `members:read_phone` 物理剥离手机号）。
- 共享契约 / 数据迁移 / 依赖变更说明：无共享契约破坏性变更、无数据库迁移、无新增第三方依赖；未修改 `docs/`、`specs/`、`specs/golden/`、`specs/evals/`、`scripts/verify-golden-data.py`、`migrations/0001`–`0005` 或 `.env`。
- 发现但未处理的其他问题：无。

## 审核结论（Gemini 总控，2026-12-17）
- Diff 与红线检查：完整审阅 `packages/domain/src/ai-guardrails.ts`、`apps/api/src/services/services.service.ts`（`matched_orgs` CTE 去重定位企业后加载全部授权 `memberLinks` 且不二次按 `q` 裁剪）、`apps/web/src/lib/services-ui.ts`、`apps/web/src/pages/ServicesPage.tsx`（企业筛查受控分页 `matchPage`、筛选重置与桌面/390px 响应式分页条）、`t32-m3-final-closure.integration.test.ts` 与 `e2e/tests/m3-operations.spec.ts`；确认未触碰 `specs/`、`specs/golden/`、`specs/evals/`、`scripts/verify-golden-data.py`、`migrations/0001`–`0005`、`.env` 或依赖清单。
- 独立复算 / 抽查结果（总控无缓存全量复跑）：
  - **T-L1**：`python3 -B scripts/verify-golden-data.py` **302/302 PASS**（M1 113 + M2/M3 189）；`pnpm test:coverage --no-cache` & `pnpm test:unit --no-cache` **40/40 文件、524/524 单测 PASS**，`packages/domain` **100% Stmts / 100% Branch / 100% Funcs / 100% Lines**；
  - **T-L2**：`pnpm test:integration --no-cache`（真实 PG 54331）**25/25 文件、136/136 PASS**（含 `t32-m3-final-closure.integration.test.ts` 3/3 全覆盖 M-02/M-03/M-04）；
  - **T-L3**：`pnpm test:e2e`（Playwright）**50/50 PASS**（含新增 >50 家跨页 1280×800 与 390×844 翻页至第 2 页末位企业双入口与会长无手机号校验）；
  - **T-L4**：`pnpm lint`（0/0）、`pnpm typecheck`（5/5）、`pnpm build`（5/5）、`pnpm check:licenses`（177 prod / 389 total 0 违规）、`pnpm audit --audit-level high`（0 critical / 0 high）、`git archive HEAD` `check:secrets` **0 告警**；
  - **T-L6 真实 DeepSeek 云端模型评测**：本轮未变更 LLM Prompt、工具定义或评测集（沿用 `reviews/t-l6-eval-latest.json` v1.5.1 45/45 PASS 有效基线）；
  - **独立验收环境 `http://localhost:13100`**：基于 T32 镜像干净重建，现场实测理事长与秘书长双角色 M-02 三条变体 6/6 前置拦截（`RECORD_PAYMENT` → `/activities`、`toolCalls=[]`、当日配额保持 `0`）且 `ALLOW-29` 正常放行；随后已再次 `down -v && up -d --wait` 并二次幂等灌种重置回 100% 零污染原始验收库。
- 结论：通过（二轮复验剩余 3 项 Major 已彻底根因闭环，交回独立 GPT-6.3-Astra 执行最终 Gate 3 放行复验）
