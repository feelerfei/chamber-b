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
