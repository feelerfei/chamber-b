# T24：M3-A 工程安全升级（DEC-25：Zod v4 + Vitest v5 + CI 高危依赖门禁）

> **前置依赖**：`dev/m3` 基于 `dev/m2`（`3c00815`）切出，且 M3-A 阶段 1 设计获用户拍板（卡点 1）
> **对应规格**：[06-第三期运营与治理功能规格与数据模型.md](../specs/06-第三期运营与治理功能规格与数据模型.md) §一、[DEC-25](../specs/04-待决与默认口径登记册.md)
> **对应验收场景**：`C01`

---

## 一、目标范围
1. 将工作区全部 `zod` 依赖平滑升级至 `^4.6.7`（MIT 许可，修复 `GHSA-mrhx-c7xc-m3w5`），完成 `packages/contracts`、`apps/api`、`apps/web` 与 `scripts` 全部 Schema 及错误解析适配（**严禁改变任何对外 HTTP JSON 结构、字段名、错误码或中文校验提示语**）；
2. 将根目录 `vitest` 与 `@vitest/coverage-v8` 升级至 `^5.1.2`（MIT 许可，彻底移除存在 2 项 critical 漏洞的开发期 `tinypool@1.1.1`），适配 `vitest.config.ts` / `vitest.integration.config.ts`；
3. 在 `.github/workflows/ci.yml` 新增 `T-L4 Dependency High-Severity Audit` 步骤（执行 `pnpm audit --audit-level high`），补齐《开发流程与验收规范》T-L4 全项门禁；
4. 保持既有 M1/M2 全量自动化测试与许可证扫描 100% 绿灯。

## 二、明确不做
- 不变更任何数据库迁移脚本、表结构或业务规则；
- 不引入任何非商用或 GPL/AGPL/SSPL/LGPL 依赖；
- 不静默通过 `ignoreGhsas` 隐藏高危告警（必须真正清零）。

## 三、验收与完成标准（Gate 2）
1. `pnpm audit --audit-level high` 退出 0（0 critical / 0 high）；
2. `pnpm audit --prod --audit-level high` 退出 0（0 critical / 0 high）；
3. `pnpm check:licenses` 退出 0（0 许可违规）；
4. `python3 -B scripts/verify-golden-data.py`（274/274 PASS）；
5. `pnpm lint`、`pnpm typecheck`、`pnpm build` 退出 0；
6. `pnpm test:coverage` 全绿且 `packages/domain` 保持 100% 四维覆盖；
7. `pnpm test:integration`（真实 PG 54331 全绿）与 `pnpm test:e2e`（Playwright 41/41 全绿）。

---

## 执行记录（编码 Subagent，2026-12-16）
- 分支 / Commit：`dev/m3`（基于 `088500e`，未执行 commit，待总控审核后统一提交）
- 改动概要：
  1. **依赖升级**：
     - 根目录 [package.json](file:///Users/yunfeiyang/flyspace/project/chamber-b/package.json)：`vitest` `^3.1.1 → ^5.1.2`、`@vitest/coverage-v8` `3.2.7 → ^5.1.2`（实际解析 `5.1.2`，MIT，彻底移除 `tinypool@1.1.1`）；
     - [packages/contracts/package.json](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/package.json) 与 [apps/api/package.json](file:///Users/yunfeiyang/flyspace/project/chamber-b/apps/api/package.json)：`zod` `^3.24.2 → ^4.6.7`（实际解析 `4.6.7`，MIT，修复 `GHSA-mrhx-c7xc-m3w5`），同步更新 `pnpm-lock.yaml`（净减 51 个安装依赖包）。
  2. **Zod v4 全量兼容适配（不改变任何对外 JSON 结构、字段名、错误码、HTTP 状态码或中文提示语）**：
     - [packages/contracts/src/error-map.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/error-map.ts)：迁移至 Zod v4 原生 `z.core.$ZodErrorMap` 与 `z.config({ customError: zhCnZodErrorMap })`，完整适配 v4 issue codes（`invalid_type`/`invalid_value`/`invalid_format`/`too_small`/`too_big`/`unrecognized_keys`/`invalid_union`/`not_multiple_of`/`invalid_key`/`invalid_element`/`custom`，含 `origin`、`divisor`、`input` 与 `int`/`NaN`/`Infinity` 判定）；
     - [packages/contracts/src/envelope.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/envelope.ts)、[packages/contracts/src/ai.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/ai.ts)、[packages/contracts/src/members.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/members.ts)：将单参 `z.record(z.unknown())` 升级为双参 `z.record(z.string(), z.unknown())`；将带定制文案的 `.strict('...')` 迁移为 `z.strictObject(..., { error: (iss) => iss.code === 'unrecognized_keys' ? '...' : undefined })`（确保非法字段沿用原中文文案、非对象输入仍走全局中文类型提示）；
     - [packages/contracts/src/dues.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/dues.ts)、[stats.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/stats.ts)、[workbench.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/workbench.ts)、[imports.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/imports.ts)、[config.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/config.ts)、[enums.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/enums.ts)、[ai.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/ai.ts)：将已弃用的 `code: z.ZodIssueCode.custom` 统一替换为 `code: 'custom'`；
     - [packages/contracts/src/members.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/members.ts)、[dues.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/dues.ts)、[admin-users.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/admin-users.ts)、[audit-logs.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/audit-logs.ts)、[stats.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/stats.ts)、[workbench.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/src/workbench.ts)：将可选查询字段 `.optional().transform(...)` 调整为 `.transform(...).optional()`，保持 Zod v4 下 `z.infer` 可选属性类型与 v3 完全一致；
     - [apps/api/src/app.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/apps/api/src/app.ts)：将 `z.setErrorMap(zhCnZodErrorMap)` 切换为 `z.config({ customError: zhCnZodErrorMap })`；
     - [apps/api/src/services/ai-drafts.service.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/apps/api/src/services/ai-drafts.service.ts)：将已弃用的 `.passthrough()` 替换为 `.loose()`。
  3. **CI 高危依赖门禁**：
     - [.github/workflows/ci.yml](file:///Users/yunfeiyang/flyspace/project/chamber-b/.github/workflows/ci.yml)：新增 `T-L4 Dependency High-Severity Audit` 步骤（执行 `pnpm audit --audit-level high`）。
  4. **新增 Zod v4 回归单测**：
     - [packages/contracts/test/t24-zod4-compat.test.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/packages/contracts/test/t24-zod4-compat.test.ts)（5 项测试：Finance DTO `.strip()` 敏感字段物理剥离、`z.strictObject()` / `.strict()` 定制中文提示与非对象回退、`z.record(z.string(), z.unknown())`、全量 Zod v4 issue code / 字符串格式中文化无英文泄露、可选查询 Schema 类型与空白归一化）；
     - [apps/api/test/t24-zod4-error-handler.unit.test.ts](file:///Users/yunfeiyang/flyspace/project/chamber-b/apps/api/test/t24-zod4-error-handler.unit.test.ts)（验证 Fastify `error instanceof ZodError` 统一格式化 `400 VALIDATION_ERROR` 信封与中文 `issues`）。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red 基线**：升级前执行 `pnpm audit --audit-level high` 返回退出码 `1`，报告 3 项高危/严重漏洞：`tinypool <=2.1.0`（critical，`GHSA-5gmw-xhrv-c9v3`）、`tinypool <2.1.2`（critical，`GHSA-85c8-ppgw-ccpr`）、`zod <4.6.6`（high，`GHSA-mrhx-c7xc-m3w5`），总计 `8 moderate | 1 high | 2 critical`。升级依赖后立即执行 `pnpm typecheck` 暴露 `packages/contracts`（`z.record` 单参、`.strict(msg)`、`ZodErrorMap`/`ZodIssueCode`）及随后 `apps/api`（`.optional().transform()` 类型推断变化）共 2 批编译错误。
  - **Green 实现与回归**：逐项完成 Zod v4 适配并新增 2 个回归测试文件后，所有 Gate 2 命令（审计、许可、Golden Data、lint、typecheck、build、覆盖率、真实 PG 集成测试、Playwright E2E）全部一次绿灯通过；Vitest 5.1.2 直接兼容现有 `vitest.config.ts` / `vitest.integration.config.ts` 无需修改配置。
- 已验证（具体命令与实际结果）：
  - `pnpm audit --audit-level high` → 退出 `0`（`0 critical / 0 high`，仅余 `2 moderate`）
  - `pnpm audit --prod --audit-level high` → 退出 `0`（`0 critical / 0 high`，仅余 `2 moderate`）
  - `pnpm check:licenses` → 退出 `0`（PASS：prod 177 条 / 全树 389 个包，0 违规）
  - `python3 -B scripts/verify-golden-data.py` → 退出 `0`（`OK: All 274 Golden Data assertions verified across 11 rule suites (M1: 113 + M2/M3: 161).`）
  - `pnpm lint` → 退出 `0`（0 errors / 0 warnings）
  - `pnpm typecheck` → 退出 `0`（5 个 workspace 全部通过）
  - `pnpm build` → 退出 `0`（`domain`、`contracts`、`api`、`web` 全部构建成功，`web` 正常产出 `zod-vendor` chunk）
  - `pnpm test:coverage` → 退出 `0`（35 test files / 434 tests 全部通过，`packages/domain` 保持 `100%` Stmts / `100%` Branch / `100%` Funcs / `100%` Lines）
  - `pnpm test:integration` → 退出 `0`（真实 PG 54331，18 test files / 101 tests 全部通过，耗时 22.56s）
  - `pnpm test:e2e` → 退出 `0`（Playwright 41/41 全部通过，耗时 56.8s）
- 未验证项及原因：
  - GitHub Actions 远端 CI 实际触发运行（未推送远端，仅本地验证 `.github/workflows/ci.yml` 新增步骤命令 `pnpm audit --audit-level high` 退出 0）。
- 涉及的默认口径编号：`DEC-25`（同时完整保留 `DEC-11`、`DEC-22`、`DEC-24` 既有严格校验与字段隔离语义）
- 共享契约 / 数据迁移 / 依赖变更说明：
  - **数据迁移**：无变更（0 迁移文件修改）；
  - **共享契约**：对外 REST JSON 结构、字段名、错误码、HTTP 状态码与中文校验提示语 100% 保持不变；仅内部 Schema 实现升级至 Zod v4；
  - **依赖变更**：`zod` `3.25.76 → 4.6.7`（MIT）、`vitest` `3.2.7 → 5.1.2`（MIT）、`@vitest/coverage-v8` `3.2.7 → 5.1.2`（MIT），未使用 `ignoreGhsas`，未引入任何传染性或非商用许可依赖。
- 发现但未处理的其他问题：
  - `apps/web` `vite build` 时 Rollup 对 `zod@4.6.7` 上游包内部 `@__PURE__` 注释位置输出 2 条无害提示信息（不影响产物正确性或退出码，属上游 `zod@4.6.7` 源码注释，未做越界改动）；
  - 本机未跟踪的 `.env` 会使 `pnpm check:secrets` 报告本地开发 API Key（遵循红线未读取或修改 `.env`；CI 环境无 `.env` 不受影响）。

## 审核结论（Gemini 总控，2026-12-16）
- Diff 与红线检查：逐文件审阅 22 个改动文件，确认 `zod`（`4.6.7`, MIT）与 `vitest`/`@vitest/coverage-v8`（`5.1.2`, MIT）平滑升级，彻底移除存在 2 项 critical 漏洞的 `tinypool@1.1.1`，未使用 `ignoreGhsas`；`packages/contracts/src/error-map.ts` 完整适配 Zod v4 `z.core.$ZodErrorMap` 与中文提示；Finance `.strip()` 字段物理剥离与 `z.strictObject()` 中文文案通过新增 2 组回归测试验证；未修改任何 Spec、Golden Data、历史迁移或业务规则；`.github/workflows/ci.yml` 已新增 `T-L4 Dependency High-Severity Audit`。
- 独立复算 / 抽查结果：总控独立复跑全量门禁全部通过：`python3 -B scripts/verify-golden-data.py`（274/274 PASS）、`pnpm audit --audit-level high`（0 critical / 0 high）、`pnpm audit --prod --audit-level high`（0 critical / 0 high）、`pnpm check:licenses`（177 prod / 389 total，0 违规）、`pnpm lint`（0/0）、`pnpm typecheck`（5/5）、`pnpm build`（5/5）、`pnpm test:coverage`（35 files / 434 tests PASS，`packages/domain` 100%/100%/100%/100%）、`pnpm test:integration`（18 files / 101 tests PASS）、`pnpm test:e2e`（Playwright 41/41 PASS）。
- 结论：通过
