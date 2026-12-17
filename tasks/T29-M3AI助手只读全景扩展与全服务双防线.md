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
