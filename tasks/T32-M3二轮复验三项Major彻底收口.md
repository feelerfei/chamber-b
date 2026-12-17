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
