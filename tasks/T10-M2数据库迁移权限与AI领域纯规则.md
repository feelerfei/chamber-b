# T10 — M2 数据库迁移、权限扩展与 AI 领域纯规则（M2 起步底座）

- **里程碑**：M2（第二期：AI 助手）
- **前置依赖**：M1 `v0.1.0`（`T0`–`T9` 全部关闭）
- **对应 Spec**：[05-第二期AI助手功能规格与数据模型.md](../specs/05-第二期AI助手功能规格与数据模型.md)（§一、§二、§三、§五）、[04-待决与默认口径登记册.md](../specs/04-待决与默认口径登记册.md)（`DEC-19`–`DEC-23`）
- **覆盖标准答案**：[ai-date-resolver.golden.json](../specs/golden/ai-date-resolver.golden.json)、[ai-guardrails.golden.json](../specs/golden/ai-guardrails.golden.json)

---

## 一、目标范围
1. **向前追加数据库迁移 `migrations/0004_m2_ai_assistant.sql`**（严禁改动 `0001`–`0003`）：
   - 向 `role_permissions` 幂等追加 `('COUNCIL_CHAIR', 'ai:use')` 与 `('SECRETARY_GENERAL', 'ai:use')`（其余 4 角色绝不授予）；
   - 向 `system_configs` 幂等追加 `ai_daily_budget_fen`（`2000`）、`ai_daily_request_limit`（`200`）、`ai_mask_phone_for_llm`（`true`）；
   - 新建 4 张业务表与索引：`ai_conversations`、`ai_messages`、`ai_drafts`、`ai_usage_logs`（完整约束见 Spec 05 §五）；
   - 同步更新 `apps/api/test/t0-foundation.integration.test.ts`（含 `0004` 与新增 4 表、21 项权限、`COUNCIL_CHAIR`/`SECRETARY_GENERAL` 各 19 项权限）及 `scripts/restore-verify.sh`（`schema_migrations >= 4`），并验证 `provisionAppRole` 自动为低权限 `chamber_app` 授予新 4 表 CRUD 且 `audit_logs` 权限仍严格保持 `[INSERT, SELECT]`。
2. **零依赖 AI 领域纯规则（`packages/domain`，保持 100% Stmts/Branch/Funcs/Lines 覆盖）**：
   - `packages/domain/src/types.ts`：向 `PERMISSION_CODES` 追加 `'ai:use'`，补充 AI 枚举类型（`AiDraftType`, `AiDraftStatus`, `AiUsageOperationType`, `AiUsageStatus`, `AiForbiddenIntentCategory`）；
   - `packages/domain/src/ai-date-resolver.ts`：纯函数 `resolveChineseRelativeDate(expression, today)`（支持今天/昨天/前天/明天/后天/本周X/下周X/本月底/下月底/M月D日/YYYY-MM-DD，以北京时间 `today` 为基准，ISO 周一为每周第一天）；
   - `packages/domain/src/ai-guardrails.ts`：纯函数 `detectForbiddenAiIntent(text)`（精确识别 PRD 5.1 规定的 8 类高危禁区意图并给出对应管理页跳转路径）与 `verifyAiNumericConsistency(answerText, groundedNumbers)`（从回复文本提取金额/百分比/计数并与工具返回事实集合核对，检出编造数字）；
   - `packages/domain/src/ai-budget.ts`：纯函数 `estimateAiUsageCostMicroYuan(...)`（支持 `deepseek-flash` 峰谷 + 缓存命中整数微元精确计费，向上取整为分）与 `evaluateAiDailyBudget(...)`（判定当日费用或次数是否触发熔断）；
   - 所有纯规则 100% 驱动自 M2 Golden Data（`ai-date-resolver.golden.json`、`ai-guardrails.golden.json`），并与 `python3 scripts/verify-golden-data.py` 100% 一致。
3. **共享契约扩展（`packages/contracts`）**：
   - 新增 `packages/contracts/src/ai.ts` 并在 `index.ts` 导出：AI 状态 DTO、对话/消息/事实卡片/引用链接 DTO、草稿箱与确认请求 Schema（`.strict()` 物理拒绝 `idCard`/`politicalStatus`/`education` 等敏感字段）、AI 用量汇总 DTO、新增 `AI_*` 错误码。

## 二、明确不做
- 不在本任务实现大模型 HTTP 客户端或路由端点（归属 `T11` / `T12`）；
- 不引入任何第三方依赖（`pnpm-lock.yaml` 零变更）；
- 不修改 M1 已定稿 Golden Data 与历史迁移 `0001`–`0003`。

## 三、TDD 与完成标准
1. Red → Green → Refactor：先写 M2 Golden Data 驱动单测与 `0004` 集成测试确认失败，再实现至全绿；
2. `pnpm test:coverage`（`packages/domain` 全部文件 100% 覆盖）、`python3 scripts/verify-golden-data.py`（M1 113 条 + M2 全部断言全绿）、`pnpm test:integration`（含低权限 `chamber_app` 对 4 张新表的读写与 `audit_logs` 权限复核）、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm check:licenses`、`pnpm check:secrets` 全绿。

---

## 执行记录（编码 Subagent，2026-12-10）
- 分支 / Commit：`dev/m2`（基线 `362af19`，按协作铁律未自行 `git commit`，待 Gemini 总控复核后统一提交）
- 改动概要：
  1. **只向前追加数据库迁移与脚本更新**：
     - 新增 `migrations/0004_m2_ai_assistant.sql`：幂等向 `role_permissions` 追加 `('COUNCIL_CHAIR', 'ai:use')` 与 `('SECRETARY_GENERAL', 'ai:use')`（其余 4 角色绝不授予）；幂等向 `system_configs` 追加 `ai_daily_budget_fen`（`2000`）、`ai_daily_request_limit`（`200`）、`ai_mask_phone_for_llm`（`true`）；新建 4 张 M2 AI 业务表及索引（`ai_conversations`、`ai_messages`、`ai_drafts`、`ai_usage_logs`，完整 CHECK / FK / `ON DELETE CASCADE` 约束对齐 Spec 05 §五）。
     - 更新 `scripts/restore-verify.sh`：将 `schema_migrations` 最小行数检查由 `3` 升至 `4`。
     - 同步更新 `apps/api/test/t0-foundation.integration.test.ts`：覆盖 `0004_m2_ai_assistant.sql`、33 张业务表、21 项权限（理事长/秘书长各 19 项）及 3 项 AI `system_configs` 默认种子。
  2. **零依赖 AI 领域纯规则（`packages/domain`）**：
     - 更新 `packages/domain/src/types.ts` 与 `packages/domain/src/index.ts`：向 `PERMISSION_CODES` 追加 `'ai:use'`（共 21 项），新增 AI 枚举常量与类型（`AiDatePurpose`、`AiDraftType`、`AiDraftStatus`、`AiConfirmedTargetType`、`AiMessageRole`、`AiUsageOperationType`、`AiUsageStatus`、`AiForbiddenIntentCategory`、`AiBudgetBlockReason`、`AiProviderMode`）。
     - 新增 `packages/domain/src/ai-date-resolver.ts`：实现 `resolveChineseRelativeDate(expression, today, purpose)`（ISO 周一为每周第 1 天，支持今天/昨天/前天/明天/后天/本周X/这周X/下周X/本月底/下月底/M月D日/YYYY-MM-DD，及 `COMM_DATE` 未来日期告警标记）。
     - 新增 `packages/domain/src/ai-guardrails.ts`：实现 `detectForbiddenAiIntent(prompt)`（8 类高危禁区前置拦截与正式管理页跳转路径，放行流程咨询类问答）与 `verifyAiNumericConsistency(answerText, groundedNumbers)`（数字无幻觉一致性校核，兼容元/万元与千分位并排除日期/年度/P1-P4）。
     - 新增 `packages/domain/src/ai-budget.ts`：实现 `isShanghaiPeakHour(now)`、`estimateAiUsageCostMicroYuan(input)`（整数放大 20 倍精确微元计费，人民币分向上取整）与 `evaluateAiDailyBudget(input)`（日费用/次数熔断判定）。
  3. **共享契约扩展（`packages/contracts`）**：
     - 更新 `packages/contracts/src/error-codes.ts`：新增 7 个 Spec 05 `AI_*` 错误码（`AI_NOT_CONFIGURED`、`AI_DAILY_BUDGET_EXCEEDED`、`AI_PROVIDER_ERROR`、`AI_OUTPUT_INVALID`、`AI_ID_CARD_REJECTED`、`AI_DRAFT_ALREADY_PROCESSED`、`AI_DRAFT_EXPIRED`）。
     - 更新 `packages/contracts/src/enums.ts` 与 `packages/contracts/src/index.ts`：导出全部 AI 枚举与 Zod Enum Schema。
     - 新增 `packages/contracts/src/ai.ts`：定义 AI 状态 DTO（`.strip()` 防 Key 泄露）、只读对话/事实卡片/引用/数字校验 DTO、口述沟通与拍照建档草稿 DTO、严格请求 Schema（`ConfirmMemberFromPhotoDraftRequestSchema` / `ConfirmCommunicationDraftRequestSchema` / `ConfirmAiDraftRequestSchema` 使用 `.strict()` 物理拒绝 `idCard`/`politicalStatus`/`education`）及 AI 用量统计 DTO。
  4. **新增自动化测试**：
     - `packages/domain/test/golden-ai-date-resolver.test.ts`（加载 `ai-date-resolver.golden.json` 18 条 + 边界补测，共 22 条）；
     - `packages/domain/test/golden-ai-guardrails.test.ts`（加载 `ai-guardrails.golden.json` 26 条 + 边界补测，共 31 条）；
     - `packages/contracts/test/t10-ai-contracts.test.ts`（5 条契约与隐私严格拒绝单测）；
     - `apps/api/test/t10-m2-migration-and-role.integration.test.ts`（4 条真实 PG `54331` 集成测试，覆盖 `0004` 幂等、`ai:use` 权限矩阵、4 表物理约束、`provisionAppRole` 低权限角色 32 表 CRUD 且 `audit_logs` 严格仅 `[INSERT, SELECT]` 并在 `afterAll` 清理临时角色）。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red（先写测试确认失败）**：
    - `pnpm exec vitest run --config vitest.config.ts packages/domain/test/golden-ai-date-resolver.test.ts packages/domain/test/golden-ai-guardrails.test.ts packages/contracts/test/t10-ai-contracts.test.ts` → 3 个测试文件全部失败（56 failed / 58 tests，`resolveChineseRelativeDate`、`detectForbiddenAiIntent`、`verifyAiNumericConsistency`、`estimateAiUsageCostMicroYuan`、`isShanghaiPeakHour` 与 `packages/contracts` AI Schema 尚未实现）；
    - 拉起本地测试库 `docker compose -f docker/docker-compose.dev.yml up -d --wait postgres-test`（端口 `54331`）后运行 `pnpm exec vitest run --config vitest.integration.config.ts apps/api/test/t10-m2-migration-and-role.integration.test.ts` → 4/4 失败（缺少 `0004_m2_ai_assistant.sql`、`ai:use` 权限、`ai_conversations` 表以及 `businessTablesGranted` 实为 `28` 而非 `32`）。
  - **Green（实现后全绿）**：
    - 完成 `0004` 迁移、`packages/domain`、`packages/contracts`、`scripts/restore-verify.sh` 及 `t0-foundation.integration.test.ts` 更新，构建 workspace 包后全部新增与历史单测、集成测试全绿。
- 已验证（具体命令与实际结果）：
  - `pnpm test:coverage`：**已验证通过** — 25 test files / 266 tests passed；`packages/domain/src/**/*.ts` 全部 16 个文件 **100% Stmts / 100% Branch / 100% Funcs / 100% Lines**。
  - `python3 scripts/verify-golden-data.py`：**已验证通过** — `OK: All 160 Golden Data assertions verified across 10 rule suites (M1: 113 + M2: 47).`
  - `pnpm test:integration`（真实 PostgreSQL 16 `127.0.0.1:54331`）：**已验证通过** — 10 test files / 52 tests passed（含 `t10-m2-migration-and-role.integration.test.ts` 4/4 与 `t0`–`t9` 全量零回归）。
  - `pnpm lint`：**已验证通过** — 0 errors, 0 warnings。
  - `pnpm typecheck`：**已验证通过** — `e2e`、`packages/domain`、`packages/contracts`、`apps/api`、`apps/web` 全量无错。
  - `pnpm build`：**已验证通过** — 全 workspace 包与前端 Vite 产物构建成功。
  - `pnpm check:licenses`：**已验证通过** — 177 生产依赖条目 / 440 全量依赖合规，无新增第三方依赖（`pnpm-lock.yaml` 零变更）。
  - `pnpm check:secrets`：**已验证通过** — 扫描 226 个文件，无密钥、私钥或明文手机号泄露。
  - `bash -n scripts/restore-verify.sh`：**已验证通过** — 语法校验通过。
- 未验证项及原因：
  - 未执行 `scripts/restore-verify.sh` 的端到端真实加密归档恢复演练（当前任务无新增备份归档文件，仅变更最小迁移计数阈值 `3 -> 4`，已做 `bash -n` 静态校验；端到端备份恢复演练将在 M2 完整验收环境环节执行）。
  - 未运行 `pnpm test:e2e`（T10 仅涉及数据库迁移、领域纯规则与契约，未变更前端与 API 路由）。
- 涉及的默认口径编号：`DEC-11`（不收集身份证号/政治面貌/学历，请求 `.strict()` 物理拒绝）、`DEC-20`（`ai_mask_phone_for_llm` 默认 `true`）、`DEC-21`（`ai_daily_budget_fen=2000`、`ai_daily_request_limit=200` 及微元精确计费）、`DEC-22`（确认建档默认勾选归档原申请表签批文件 `attachApprovalFile: true`）。
- 共享契约 / 数据迁移 / 依赖变更说明：
  - 数据迁移：新增只向前追加迁移 `migrations/0004_m2_ai_assistant.sql`，历史迁移 `0001`–`0003` 未做任何修改。
  - 共享契约：`@chamber/domain` 新增 `'ai:use'` 权限码与 AI 领域纯函数/枚举；`@chamber/contracts` 新增 7 个 `AI_*` 错误码、AI Zod 枚举与 `ai.ts` 全套 DTO/请求 Schema。
  - 依赖变更：零新增依赖，`pnpm-lock.yaml` 未改动。
- 发现但未处理的其他问题：
  - `packages/contracts/src/config.ts` 中 `UpdateSystemConfigsRequestSchema` 尚未开放 `ai_daily_budget_fen`、`ai_daily_request_limit`、`ai_mask_phone_for_llm` 三个配置键的在线更新（按范围控制留在后续配置管理/T11–T13 任务单处理）。

## 审核结论（Gemini 总控，2026-12-10）
- Diff 与红线检查：
  - 逐行审阅全部改动文件（`migrations/0004_m2_ai_assistant.sql`、`packages/domain/src/{types,ai-date-resolver,ai-guardrails,ai-budget,index}.ts`、`packages/contracts/src/{error-codes,enums,ai,index}.ts`、`scripts/restore-verify.sh`、`apps/api/test/t0-foundation.integration.test.ts` 及全部新增测试文件）。
  - 确认红线全绿：`docs/`、`specs/`、`reviews/`、历史迁移 `0001`–`0003` 与 `pnpm-lock.yaml` 零修改；`ai:use` 严格仅授予 `COUNCIL_CHAIR` 与 `SECRETARY_GENERAL`；`ConfirmMemberFromPhotoDraftRequestSchema` 等确认请求均采用 `.strict()` 物理拒绝 `idCard`/`politicalStatus`/`education`；全部测试数据使用虚构姓名与合规脱敏手机号；零新增第三方依赖。
- 独立复算 / 抽查结果：
  - `python3 scripts/verify-golden-data.py`：**PASS**（`160/160`：M1 113 + M2 47，与 TypeScript 领域纯规则实现 100% 一致）；
  - `pnpm test:coverage`：**PASS**（25 files / 266 tests；`packages/domain/src/**/*.ts` 全部 16 个文件 **100% Stmts / 100% Branch / 100% Funcs / 100% Lines**）；
  - `pnpm test:integration`（真实 PostgreSQL 16 `54331`）：**PASS**（10 files / 52 tests，验证 `0004` 幂等、4 张新表 CHECK/FK/CASCADE、`provisionAppRole` 为低权限角色授予 32 表 CRUD 且 `audit_logs` 严格仅 `[INSERT, SELECT]`）；
  - `pnpm lint`（0 errors / 0 warnings）、`pnpm typecheck`、`pnpm build`、`pnpm check:licenses`（177 生产 / 440 全量合规）、`pnpm check:secrets`（226 文件 0 泄露）、`bash -n scripts/restore-verify.sh`：全部 **PASS**。
- 结论：**通过（Gate 2 放行）**。留存交接提醒：`T11` 需同步扩展 `packages/contracts/src/config.ts` 的 `UpdateSystemConfigsRequestSchema` 与 `ConfigService.updateSystemConfigs`，开放 `ai_daily_budget_fen`、`ai_daily_request_limit`、`ai_mask_phone_for_llm` 三个配置键的在线更新。
