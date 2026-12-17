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
