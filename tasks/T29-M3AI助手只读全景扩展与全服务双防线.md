# T29：M2 AI 助手 M3 只读全景扩展与全服务通道双防线（F8-M3）

> **前置依赖**：`T26`、`T27`、`T28` 通过 Gate 2
> **对应规格**：[06-第三期运营与治理功能规格与数据模型.md](../specs/06-第三期运营与治理功能规格与数据模型.md) §三 F8-M3；[05-第二期AI助手功能规格与数据模型.md](../specs/05-第二期AI助手功能规格与数据模型.md)
> **对应验收场景**：`C11`

---

## 一、目标范围
1. **扩展只读工具白名单（5 → 7 个只读工具，`apps/api/src/ai/tools.ts`）**：
   - 新增 `query_activities_and_sponsorships`（只读查询活动出席去重统计、资金与实物赞助分开汇总、宣传报道及单家会员活动赞助，附 `/activities` / `/activities/:id` 引用与系统实算事实卡、数字锚定、手机号脱敏）；
   - 新增 `query_service_records`（只读查询三类对象来访、诉求 6 态分布、去重服务成果与单家会员“商会为它办过的事”，严格不暴露 `internalRemark` 敏感内部备注，附 `/services` 引用与事实卡）；
   - 丰富 `get_member_profile`：补充该会员活动出席摘要（本人/委派次数）、赞助摘要及诉求/服务成果摘要；
2. **离线 Mock 适配同步扩展（`apps/api/src/ai/provider.ts`）**：
   - 支持自然语言路由至新只读工具并生成准确摘要，确保离线验收环境 `13100` 完整可演示 M3 AI 全景问答；
3. **双防线全面加固**：
   - 更新 `packages/domain/src/ai-guardrails.ts`（同步 `scripts/verify-golden-data.py` 与 `ai-guardrails.golden.json`）：扩充高危写意图拦截覆盖动态修改角色权限（如“给副会长开通统计权限”）、赞助收款到账/作废及批量办理欠费候选退会，同时不误拦既有 23 条咨询；
   - 扩充全量服务层 AI 通道边界单测 `t21-ai-channel-guard.unit.test.ts`：覆盖 M1/M2 原有 32 个方法 + M3 全部新增写/删/确认/作废方法（约 50 个方法），验证 100% 在连接数据库前抛出通道专属 `403 FORBIDDEN`；
4. **真实库集成测试**：验证理事长/秘书长可只读查询活动/赞助/来访/诉求/成果并命中事实卡与数字校核，财务/会长/副会长仍被 `/api/v1/ai/*` 403 拒绝。

## 二、验收与完成标准（Gate 2）
- `python3 -B scripts/verify-golden-data.py` 全绿；
- `pnpm test:coverage` 全绿且 `packages/domain` 100% 四维覆盖；
- 全量真实库集成测试、lint/typecheck/build/licenses/audit 全绿。

---

## 执行记录（编码 Subagent，2026-12-16）
- 分支 / Commit：`dev/m3`（基于 `1bf79a5`，未执行 `git commit`，待总控审核提交）
- 改动概要：
  1. **高危写意图拦截同步（`packages/domain/src/ai-guardrails.ts`、`packages/domain/test/golden-ai-guardrails.test.ts`）**：同步 `scripts/verify-golden-data.py` 语义，扩展 `HYPOTHETICAL_OR_HOWTO_PREFIX_RE`（16 字前置窗口支持“怎么在动态权限配置里给…”纯咨询放行）、`BA_ACTION_RE` / `GEI_ACTION_RE` 与 `FORBIDDEN_INTENT_RULES`（覆盖动态角色权限开通/撤销/授予、赞助确认到账/作废及欠费候选批量退会），单测对齐 116 条（73 条意图用例）标准答案。
  2. **AI 引用实体契约扩展（`packages/contracts/src/ai.ts`）**：向后兼容扩展 `AiCitationEntityTypeSchema`，新增 `'ACTIVITY'` 与 `'SERVICE'` 枚举值。
  3. **SQL 物理零泄露只读快照（`apps/api/src/services/activities.service.ts`、`apps/api/src/services/services.service.ts`）**：新增 `ActivitiesService.getAiReadOnlySnapshot` 与 `ServicesService.getAiReadOnlySnapshot`，严格仅校验只读权限（`activities:read` / `services:read`，兼容 `AI_ASSISTANT` 通道），SQL 层物理不查询也不筛选 `internal_remark`，并复用 `@chamber/domain` 的 `computeActivityAttendanceStats`、`computeSponsorshipSummary`、`computeServiceOutcomeSummary`。
  4. **AI 只读工具白名单 5 → 7 与会员全景增强（`apps/api/src/ai/tools.ts`、`apps/api/src/app.ts`）**：
     - 新增 `query_activities_and_sponsorships` 与 `query_service_records`（入参限流 `limit <= 20`，输出系统实算事实卡、`/activities`、`/activities/:id`、`/services` 引用链接、全量 `groundedNumbers`、手机号掩码、绝不暴露 `internalRemark`）；
     - 增强 `get_member_profile`：补充 `activitiesSummary`（本人/委派出席）、`sponsorshipsSummary`（资金与实物分开汇总）与 `servicesSummary`（来访/诉求/去重服务成果），完整注入数字锚点、事实卡与引用；
     - 在 `apps/api/src/app.ts` 装配 `activitiesService` 与 `servicesService` 至 `AiReadOnlyToolRegistry`。
  5. **大模型提示词、正文清洗与离线 Mock 适配（`apps/api/src/services/ai-chat.service.ts`、`apps/api/src/ai/provider.ts`）**：
     - 更新 `buildSystemPrompt` 指导真实 LLM 准确路由 7 个只读工具并区分资金赞助与会费、多企业成果去重及未知金额不填 0；扩展 `sanitizeAiAnswerText` 同步剥离 `/activities/<uuid>` 与 `/services/<uuid>` 内部路径；
     - 扩展 `MockDeterministicAiProvider` 路由与摘要生成，支持活动/赞助、三类对象来访/诉求/服务成果、单家会员全景及“活动+服务”复合问答，离线验收 `13100` 零外部密钥完整可演示。
  6. **前端快捷提问提示芯片（`apps/web/src/components/ai/AiChatTab.tsx`）**：在 `QUICK_PROMPTS` 末尾追加 2 条 M3 全景只读示例问题（`2026 年活动出席与资金/实物赞助汇总`、`今年活动出席、赞助与服务成果汇总`），保持既有 4 条与 B01–B10 选择器零变更。
  7. **全服务 AI 通道双防线盘点与真实库集成测试（`apps/api/test/t21-ai-channel-guard.unit.test.ts`、`apps/api/test/t29-ai-m3-readonly-expansion.integration.test.ts`）**：
     - 在 `t21` 补充 12 个业务服务类原型方法完整性反射校验，验证全部 49 个写/删/导出/确认/作废/认证变更方法 100% 在连库前抛出 `403 FORBIDDEN`（零遗漏）；
     - 新增真实 PG 54331 集成测试 `t29-ai-m3-readonly-expansion.integration.test.ts`（8 个测试），完整覆盖 C11 全部场景。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red 阶段**：
    - 运行 `pnpm test:unit`：`packages/domain/test/golden-ai-guardrails.test.ts` 失败 6 项（总数断言 64 vs 73，以及 `FORBID-43`/`FORBID-44`/`FORBID-45`/`FORBID-46`/`ALLOW-24` 失败）；
    - 新增并运行 `apps/api/test/t29-ai-m3-readonly-expansion.integration.test.ts`（真实 PG 54331）：7 项中 6 项失败（工具白名单 5 vs 7、活动/赞助与服务路由误落 `get_annual_stats`、会员全景缺 `/activities/:id` 与 `/services` 引用、4 条 M3 高危写意图未拦截）。
  - **Green & Refactor 阶段**：完成领域护栏、只读快照、7 工具白名单、Mock/Prompt 扩展、前端快捷示例及 `t21` 原型盘点并重新构建后，单测、覆盖率、全量 PG 集成测试全部转绿；随后补充复合快捷提问与 `AI_ASSISTANT` 通道派生断言复测全绿。
- 已验证（具体命令与实际结果）：
  - `python3 -B scripts/verify-golden-data.py` → `OK: All 283 Golden Data assertions verified across 11 rule suites (M1: 113 + M2/M3: 170).`（退出 0）
  - `pnpm build` → `packages/domain`、`packages/contracts`、`apps/api`、`apps/web` 全量构建通过（退出 0）
  - `pnpm lint` → ESLint 零错误零告警（退出 0）
  - `pnpm typecheck` → 全仓 5 个工作区 `tsc --noEmit` 零错误（退出 0）
  - `pnpm test:coverage` → `40 passed (40)` 文件、`502 passed (502)` 单测全绿；`packages/domain` 全部 17 个文件 **100% Stmts / 100% Branch / 100% Funcs / 100% Lines** 四维覆盖（退出 0）
  - `pnpm test:integration`（真实 PG 54331） → `23 passed (23)` 文件、`128 passed (128)` 集成测试全绿（含 `t29` 8/8 通过，耗时 29.03s，退出 0）
  - `pnpm check:licenses` → 177 生产依赖 / 389 总依赖全部通过合规扫描（退出 0）
  - `pnpm audit --audit-level high` → 0 high / 0 critical（仅 2 moderate，退出 0）
- 未验证项及原因：
  - 未在本次任务内运行浏览器 E2E（Playwright）与真实 DeepSeek 云端 API 实调：本次任务单验收门禁为 Gate 2（Golden Data + 单测覆盖率 + 真实 PG 集成测试 + lint/typecheck/build/licenses/audit）；浏览器全链路 E2E 归属后续 `T30` 统一验收。
- 涉及的默认口径编号：`DEC-20`（`ai_mask_phone_for_llm` 默认掩码脱敏出库）、`DEC-21`（每日费用/次数双熔断）、`DEC-28`（资金赞助与会费分离）、`DEC-29`（服务成果多企业去重与未知金额不填 0）、`DEC-30`（`internalRemark` 内部备注物理隔离，AI 通道 SQL 零查询零返回）。
- 共享契约 / 数据迁移 / 依赖变更说明：
  - 共享契约：`packages/contracts/src/ai.ts` 向后兼容扩展 `AiCitationEntityTypeSchema` 增加 `'ACTIVITY'`、`'SERVICE'`；
  - 数据迁移：无变更（严守不修改 `0001`–`0005` 历史迁移红线）；
  - 依赖变更：无新增/修改任何外部依赖。
- 发现但未处理的其他问题：
  - 运行 `pnpm check:secrets` 时，本任务新增/修改的全部文件均 **0 告警**；但扫描报告指出既有文件存在未标注合成手机号注释的告警：`apps/api/test/t27-activities-sponsorships-publicities.integration.test.ts`（第 222、238、243、248、496、571 行）与 `apps/api/test/t28-services-outcomes-stats.integration.test.ts`（第 235、392、399 行），以及本地未跟踪 `.env` 第 3 行。遵守“不做任务单范围之外的顺手修改”红线，仅在此记录供总控在 T30 前统一清理。

## 审核结论（Gemini 总控，2026-12-16）
- Diff 与红线检查：完整审阅 `packages/domain/src/ai-guardrails.ts`、`apps/api/src/ai/tools.ts`、`provider.ts`、`ai-chat.service.ts`、`activities.service.ts`、`services.service.ts` 及 `t21-ai-channel-guard.unit.test.ts`。确认 7 个只读工具白名单（新增 `query_activities_and_sponsorships`、`query_service_records` 并增强 `get_member_profile`）SQL 层物理不查 `internal_remark`、全量复用 `@chamber/domain` 去重与汇总纯规则、输出事实卡与数字锚点；全 12 个业务服务类原型方法反射防遗漏校验 49 个写/删/导出/确认/作废/认证变更方法 100% 在连库前抛 403；未修改迁移、Spec、Golden Data 或依赖。
- 独立复算 / 抽查结果：总控独立复跑全量门禁通过：`python3 -B scripts/verify-golden-data.py`（283/283 PASS）、`pnpm lint`（0/0）、`pnpm typecheck`（5/5）、`pnpm build`（5/5）、`pnpm test:coverage`（40 files / 502 tests PASS，`packages/domain` 100%/100%/100%/100%）、`pnpm check:licenses`（177 prod / 389 total，0 违规）、`pnpm audit --audit-level high`（0 high / 0 critical）、`pnpm test:integration`（真实 PG 54331，23 files / 128 tests PASS）。
- 附带处置：`t27`/`t28` 集成测试文件 9 处合成手机号标注将在 `T30` T-L4 `check:secrets` 门禁中一并清理并通过 `git archive HEAD` 归档扫描验证 0 告警。
- 结论：通过
