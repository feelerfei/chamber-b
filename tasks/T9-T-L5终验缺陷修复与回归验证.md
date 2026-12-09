# T9 — T-L5 独立黑盒终验缺陷修复与回归验证（M1 Gate 3 闭环）

- **里程碑**：M1（T-L5 独立黑盒终验缺陷修复与回归）
- **前置依赖**：`T0`–`T8` 全部通过 Gate 2；独立 Claude 终验报告 [T-L5-独立黑盒终验报告-2026-12-08.md](../reviews/T-L5-独立黑盒终验报告-2026-12-08.md) 已落盘
- **对应 Spec**：已按 SDD 铁律同步更新 [01-架构与技术选型.md](../specs/01-架构与技术选型.md)、[02-第一期功能规格与接口契约.md](../specs/02-第一期功能规格与接口契约.md)、[03-数据模型与并发迁移设计.md](../specs/03-数据模型与并发迁移设计.md)、[04-待决与默认口径登记册.md](../specs/04-待决与默认口径登记册.md)
- **修复清单**：**Major 2 项（M-01、M-02）+ Minor 8 项（m-01 ~ m-08）+ 文案修正（S-02）**

---

## 一、目标范围（逐项精确对应 T-L5 报告）

### 1. Major 缺陷（必须彻底根治并补自动化回归测试）

1. **M-01：封堵伪造 `X-Forwarded-For` 绕过登录 IP 限流与伪造审计来源 IP**
   - **Nginx 层**（[docker/nginx.acceptance.conf](../docker/nginx.acceptance.conf) 与 [docker/nginx.prod.conf](../docker/nginx.prod.conf)）：
     - 将 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` 改为 **`proxy_set_header X-Forwarded-For $remote_addr;`**（单层代理直接覆盖客户端伪造头）；保留 `proxy_set_header X-Real-IP $remote_addr;`；
     - 在 `nginx.prod.conf` 中注明如前端另有云 SLB/WAF 代理时的 `set_real_ip_from` / `real_ip_header` 安全配置说明。
   - **API / Fastify 层**（[apps/api/src/config/env.ts](../apps/api/src/config/env.ts) 与 [apps/api/src/app.ts](../apps/api/src/app.ts)）：
     - 将 `trustProxy` 类型升级为 Fastify 原生支持的 `boolean | number | string | string[]`；
     - 解析 `TRUST_PROXY` 环境变量：
       - 未设置 / `'false'` / `'0'` → `false`；
       - 正整数字符串（如 `'1'`, `'2'`） → `number`（例如 `1` 表示仅信任最右侧 1 跳受信任反向代理，即使上游误透传伪造前缀也只取可信跳追加的真实 IP）；
       - 逗号分隔 IP/CIDR 列表（如 `'127.0.0.1,172.16.0.0/12'`） → `string[]`；
       - **安全启动门禁**：当 `APP_ENV === 'production'` 或 `APP_ENV === 'acceptance'` 时，**禁止配置 `TRUST_PROXY=true`**（无条件信任无限跳），启动期直接抛出清晰错误拒绝运行！
     - 同步更新 `docker/docker-compose.acceptance.yml`（`TRUST_PROXY: "1"`）、`docker/docker-compose.prod.yml`（`TRUST_PROXY: "${TRUST_PROXY:-1}"`）、`.env.prod.example`（`TRUST_PROXY=1`）、`e2e/playwright.config.ts`（`TRUST_PROXY: '1'`）。
   - **T-L2 自动化回归测试**：
     - 验证 `APP_ENV=production` / `acceptance` 传入 `TRUST_PROXY=true` 被启动拦截；
     - 验证 `trustProxy: 1` 下请求头携带 `X-Forwarded-For: 10.99.99.99, 198.51.100.20` 时，`request.ip` 与 `audit_logs.ip_address` 均精准记录 `198.51.100.20`（不受伪造前缀影响）；
     - 验证 `198.51.100.21` 触发 `429 RATE_LIMITED` 后，附加任意旋转伪造前缀 `X-Forwarded-For: 10.x.y.z, 198.51.100.21` 仍稳定返回 `429 RATE_LIMITED`。

2. **M-02：交付 `audit_logs` `BEFORE TRUNCATE` 触发器与双账号最小权限运行时数据库角色**
   - **只向前追加迁移**（严禁修改 `0001`、`0002`！）：
     - 新增 [migrations/0003_harden_audit_logs_truncate.sql](../migrations/0003_harden_audit_logs_truncate.sql)，增加语句级触发器：
       ```sql
       CREATE TRIGGER trg_audit_logs_no_truncate
         BEFORE TRUNCATE ON audit_logs
         FOR EACH STATEMENT EXECUTE FUNCTION fn_prevent_audit_log_mutation();
       ```
     - 同步更新 [apps/api/test/t0-foundation.integration.test.ts](../apps/api/test/t0-foundation.integration.test.ts)（包含 `0003` 到预期迁移列表、将篡改校验占位文件名改为 `9999_should_not_apply.sql`，并补充 `TRUNCATE audit_logs` 返回 `42501` 断言）及 [scripts/restore-verify.sh](../scripts/restore-verify.sh)（`schema_migrations >= 3` 且恢复后同时校验 `UPDATE`、`DELETE`、`TRUNCATE` 均被触发器拦截）。
   - **最小权限运行时角色置备工具**（[apps/api/src/db/provision-app-role.ts](../apps/api/src/db/provision-app-role.ts)）：
     - 幂等函数 `provisionAppRole` 与独立 CLI（在 `apps/api/package.json` 注册 `db:provision-app-role`，编译至 `dist/db/provision-app-role.js`）；
     - 校验角色名仅允许 `^[a-z_][a-z0-9_]{0,62}$`、拒绝与当前迁移管理员账号同名、拒绝空口令；
     - 创建/维护非超级用户角色（`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION LOGIN`），授予目标库 `CONNECT` 与 `public` schema 的 `USAGE`（并回收 `PUBLIC` 及应用角色的 `CREATE ON SCHEMA public`）；
     - 对除 `audit_logs` 和 `schema_migrations` 外的全部业务表授予 `SELECT, INSERT, UPDATE, DELETE`；对 `schema_migrations` 仅授予 `SELECT`；对全部序列授予 `USAGE, SELECT`；
     - 对 `audit_logs` 回收 `ALL`（含 `PUBLIC` 与应用角色）并**严格仅授予 `SELECT, INSERT`**；不移交表属主（`tableowner` 保持迁移管理员账号），使运行时角色无法 `UPDATE`、`DELETE`、`TRUNCATE` 或 `ALTER TABLE audit_logs DISABLE TRIGGER`。
   - **容器编排严格双账号隔离**（[docker/Dockerfile](../docker/Dockerfile)、[docker/docker-compose.acceptance.yml](../docker/docker-compose.acceptance.yml)、[docker/docker-compose.prod.yml](../docker/docker-compose.prod.yml)、[.env.prod.example](../.env.prod.example)）：
     - `docker/Dockerfile` 的 `api` 阶段默认 `CMD ["node", "dist/server.js"]`；
     - 在 `docker-compose.acceptance.yml` 和 `docker-compose.prod.yml` 中均新增一次性前置初始化服务（`migrate-acceptance` / `migrate`，`restart: "no"`，`depends_on: postgres: service_healthy`），仅由该初始化服务持有管理员 `DATABASE_URL` 与 `APP_DB_USER` / `APP_DB_PASSWORD`，依次执行 `node dist/db/migrate.js && node dist/db/provision-app-role.js` 后退出；
     - 运行时 `app-acceptance` / `app` 服务改为 `depends_on: migrate*: condition: service_completed_successfully`，且其环境变量 `DATABASE_URL` **仅使用低权限 `APP_DB_USER`（默认 `chamber_app`）与 `APP_DB_PASSWORD`**，绝不向运行时应用容器注入 PostgreSQL 超级用户凭据！
   - **T-L2 自动化回归测试**：
     - 在真实 PostgreSQL `54331` 上执行 `provisionAppRole` 创建低权限角色（如 `chamber_app_t9`）并用该角色新建独立 `pg.Pool` 连接；
     - 断言 `pg_roles.rolsuper = false`、`pg_tables.tableowner != 'chamber_app_t9'`、`information_schema.role_table_grants` 对 `audit_logs` 仅有 `SELECT` 与 `INSERT`；
     - 断言以该角色执行 `INSERT` / `SELECT` `audit_logs` 成功，执行 `UPDATE` / `DELETE` / `TRUNCATE` / `ALTER TABLE audit_logs DISABLE TRIGGER ALL` 全部报错失败（`42501`）；
     - 断言以该角色驱动完整 `buildApp({ pool: appRolePool })` 执行核心业务读写（登录、建档、收款、查审计）全链路畅通无权限不足报错。

### 2. Minor 缺陷（8 项全量修复 + 回归测试）

3. **m-01：禁止登记未来日期的催缴沟通（`commDate > today`）**
   - 在 [apps/api/src/services/dues.service.ts](../apps/api/src/services/dues.service.ts) `createCommunication` 中校验 `commDate <= getShanghaiTodayDate()`，若晚于今天返回 `400 VALIDATION_ERROR`（文案：`"沟通日期不能晚于今天"`）；
   - 前端 [RecordCommunicationDialog.tsx](../apps/web/src/components/RecordCommunicationDialog.tsx) 为沟通日期 `<input type="date">` 设置 `max={today}`。

4. **m-02：收款与应缴金额安全整数与合理业务上限校验（杜绝超大数 500）**
   - 在 [packages/contracts/src/enums.ts](../packages/contracts/src/enums.ts) 定义 `MAX_AMOUNT_FEN = 1_000_000_000`（单笔不超过 `¥10,000,000.00` = 1,000 万元）；
   - `AmountFenNonNegativeSchema` 与 `AmountFenPositiveSchema` 增加安全整数校验（`Number.isSafeInteger`）与上限校验 `<= MAX_AMOUNT_FEN`，超界或 `9007199254740993` / `1e15` 一律返回 `400 VALIDATION_ERROR` 中文提示，绝不触发 `500`。

5. **m-03：禁止登记未来日期的到账日期（`paidAt > today`）**
   - 在 [apps/api/src/services/dues.service.ts](../apps/api/src/services/dues.service.ts) `createPayment` 中校验 `paidAt <= getShanghaiTodayDate()`，若晚于今天返回 `400 VALIDATION_ERROR`（文案：`"到账日期不能晚于今天"`）；
   - 前端 [DuesAssessmentDetailPage.tsx](../apps/web/src/pages/DuesAssessmentDetailPage.tsx) 为到账日期 `<input type="date">` 设置 `max={today}`；
   - 同步修正 [apps/api/test/t6-payments-export.integration.test.ts](../apps/api/test/t6-payments-export.integration.test.ts) 中原使用 `2027-02-xx`/`2027-03-xx` 未来日期的测试输入（改为当日/既往合理日期，断言强度不变）。

6. **m-04：非空手机号严格校验 11 位中国大陆手机号格式（`^1[3-9]\d{9}$`）**
   - 在 [packages/contracts/src/members.ts](../packages/contracts/src/members.ts) 为 `CreateMemberRequestSchema`、`UpdateMemberRequestSchema`、`AddOrganizationContactRequestSchema` 的 `phone` 字段增加格式校验：允许 `null`/空串（留空不填），非空时必须匹配 `/^1[3-9]\d{9}$/`，否则返回 `400 VALIDATION_ERROR`（文案：`"手机号格式不正确，请填写 11 位中国大陆手机号"`）。

7. **m-05：全局中文 Zod 错误映射（杜绝英文校验原文透出）**
   - 新增 [packages/contracts/src/error-map.ts](../packages/contracts/src/error-map.ts) 并在 [packages/contracts/src/index.ts](../packages/contracts/src/index.ts) 注册全局中文 `z.setErrorMap`（同时确保 `apps/api` 启动导入生效）；
   - 覆盖 `invalid_type`（含缺必填字段 `undefined`、`nan`、`integer` 等）、`unrecognized_keys`、`invalid_enum_value`、`invalid_literal`、`too_small`、`too_big`、`invalid_string` 等常见校验码，全部输出清晰中文业务提示；
   - 补测试覆盖 T-L5 报告列出的全部 6 类英文原文场景（缺 `reason`/`voidReason`、非正数、小数、非法枚举、未知键、`NaN`），确认全部返回中文且不含原始英文提示。

8. **m-06：审计日志页面展开“变更详情”时剥离/隐藏内部 UUID**
   - 在 [apps/web/src/pages/AdminAuditLogsPage.tsx](../apps/web/src/pages/AdminAuditLogsPage.tsx) 增加递归展示脱敏辅助函数（可单测）：对 `beforeJson` / `afterJson` 渲染前隐藏所有值为标准 UUID 的内部技术字段（如 `primaryOrgId`、`memberId`、`personId`、`assessmentId`、`ruleSetId`、`attachmentId`、`userId` 等，保留全部业务可读字段与中文字段展示），桌面表格与移动端卡片均应用；
   - 补充 E2E 断言：在 `/admin/audit-logs` 展开 `MEMBER` 变更详情后，`assertNoRawUuidVisible(page)` 通过。

9. **m-07：交付安全的生产环境首个理事长初始化 CLI（`bootstrap-admin.ts`）**
   - 新增 [apps/api/src/db/bootstrap-admin.ts](../apps/api/src/db/bootstrap-admin.ts)（在根 `package.json` 与 `apps/api/package.json` 注册 `db:bootstrap-admin`，编译至 `dist/db/bootstrap-admin.js`）；
   - 允许在 `APP_ENV=production`（及任意环境）执行，但实施**一次性硬防线**：查询 `users` 表若已存在任意活跃 `COUNCIL_CHAIR` 账号则立即拒绝并退出非零；
   - 严禁硬编码默认密码！支持交互式隐藏回显 TTY 输入密码或通过 `BOOTSTRAP_ADMIN_PASSWORD` 环境变量传入，强制执行 `DEC-13` 强密码校验（生产 ≥10 位且 ≥3 类字符、不含用户名、非纯数字）；
   - 事务内写入 `users`（`COUNCIL_CHAIR` / `ACTIVE`）并写入不可篡改审计日志 `ADMIN_BOOTSTRAPPED`（全程可运行于低权限 `chamber_app` 角色）；
   - 补 T-L2 集成测试验证首账号创建、强口令拦截、二次执行拒绝、审计留痕及低权限角色兼容。

10. **m-08：交付每日加密备份调度模板与生产运维手册**
    - 在 [scripts/backup-prod.sh](../scripts/backup-prod.sh) 增加失败退出告警钩子（当配置 `BACKUP_ALERT_WEBHOOK_URL` 时，任意异常退出通过 `trap` 发送脱敏失败通知，未配置时不产生额外依赖）；
    - 新增调度与运维交付物：
      - [docker/ops/chamber-backup.cron.example](../docker/ops/chamber-backup.cron.example)（每日 02:30 加密备份 + 每月 1 日 03:30 空库恢复演练 cron 模板）；
      - [docker/ops/chamber-backup.service](../docker/ops/chamber-backup.service) 与 [docker/ops/chamber-backup.timer](../docker/ops/chamber-backup.timer)（systemd timer 调度模板）；
      - [docker/ops/README-生产部署与运维手册.md](../docker/ops/README-生产部署与运维手册.md)（完整覆盖 `.env.prod` 双数据库账号配置、迁移与启动、`bootstrap-admin.js` 首账号初始化、Nginx 单层代理与 SLB 透传配置、每日备份调度与失败告警、月度恢复演练及回滚 SOP）。

11. **S-02 顺手文案修正**：
    - 将跨会员凭证拆分冲突提示中 `"已被其他年度应缴记录使用"` 改为 `"已被其他应缴记录使用"`（[apps/api/src/services/dues.service.ts](../apps/api/src/services/dues.service.ts) 与 [apps/web/src/pages/DuesAssessmentDetailPage.tsx](../apps/web/src/pages/DuesAssessmentDetailPage.tsx)）。

---

## 二、明确不做
- 严禁修改 `docs/`、`specs/golden/*.golden.json`、`reviews/`、`migrations/0001_init_schema.sql`、`migrations/0002_seed_roles_and_defaults.sql`；
- 严禁引入新的第三方依赖（保持 `pnpm-lock.yaml` 零新增、零许可风险）；
- 不顺手跨大版本升级 `zod` 4.x（按既定决策保留 Spec 01 `Zod 3.x`）。

---

## 三、TDD 与完成标准
1. **严格 Red → Green → Refactor**：先为 M-01、M-02、m-01 ~ m-07 编写能稳定复现缺陷的失败测试（新增 `apps/api/test/t9-tl5-remediation.integration.test.ts` 与相关单元/E2E 回归用例）确认 Red，再逐项修复至全绿；
2. **全量门禁通过**：
   - `pnpm test:coverage`（`packages/domain` 保持 100% 覆盖）、`python3 scripts/verify-golden-data.py`（113/113）；
   - `pnpm test:integration`（真实 PG `54331`，全部既有 + T9 新增回归用例全绿）；
   - `pnpm test:e2e`（Playwright 全部用例全绿，含审计详情展开零 UUID 断言）；
   - `pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm check:licenses`、`pnpm check:secrets`、`bash -n scripts/backup-prod.sh scripts/restore-verify.sh` 全绿；
3. **独立验收环境彻底重建与实测**：
   - 使用 `docker compose -f docker/docker-compose.acceptance.yml down -v && docker compose -f docker/docker-compose.acceptance.yml up -d --build --wait` 重建干净验收环境，执行幂等种子脚本 `docker exec chamber-b-app-acceptance node dist/db/seed-acceptance.js`；
   - 现场验证：
     - `app-acceptance` 运行时数据库连接角色为非超级用户 `chamber_app`，`information_schema.role_table_grants` 对 `audit_logs` 仅有 `SELECT, INSERT`，且 `TRUNCATE audit_logs` 被触发器拦截；
     - 向 `http://localhost:13100/api/v1/auth/login` 发送伪造 `X-Forwarded-For: 203.0.113.77` 时无法绕过限流，且审计日志 `ip_address` 绝不是 `203.0.113.77`；
     - 使用 `scripts/backup-prod.sh` + `scripts/restore-verify.sh` 对全新验收库完成一次完整加密备份与空库恢复演练（含 `schema_migrations >= 3` 与 `TRUNCATE` 触发器校验），随后清理演练临时目录；
     - 保持验收环境干净运行（2027 应缴为 0 条、6 演示账号全 ACTIVE），供独立 Claude 复验关闭。

---

## 执行记录（编码 Subagent，2026-12-08）
- 分支 / Commit：`dev/m1`（基于 `d24134e`，工作区待 Gemini 总控审核提交，未自行 `git commit`）
- 改动概要：
  - **M-01（XFF 伪造绕过限流与污染审计 IP）**：
    - [docker/nginx.acceptance.conf](../docker/nginx.acceptance.conf) 与 [docker/nginx.prod.conf](../docker/nginx.prod.conf) 改为 `proxy_set_header X-Forwarded-For $remote_addr;`（生产模板同步补充前置 SLB/WAF 的 `set_real_ip_from` / `real_ip_header` 安全配置指引）；
    - [apps/api/src/config/env.ts](../apps/api/src/config/env.ts) 与 [apps/api/src/app.ts](../apps/api/src/app.ts) 升级 `TRUST_PROXY` 支持 `false`/正整数跳数/IP·CIDR 列表解析，`APP_ENV=production|acceptance` 启动期硬拦截 `TRUST_PROXY=true`；针对 Fastify 5.8+ 裸 `number` fail-closed 行为，将固定跳数 `N` 转为 `resolveFastifyTrustProxy` 显式函数 `(address, hop) => hop < N && isPrivateOrLoopbackIp(address)`，双重锁定跳数上限与内网/回环代理来源校验；
    - 同步更新 [docker/docker-compose.acceptance.yml](../docker/docker-compose.acceptance.yml)、[docker/docker-compose.prod.yml](../docker/docker-compose.prod.yml)、[.env.prod.example](../.env.prod.example) 与 [e2e/playwright.config.ts](../e2e/playwright.config.ts) 为 `TRUST_PROXY=1`。
  - **M-02（`audit_logs` `TRUNCATE` 触发器与双账号最小权限运行时角色）**：
    - 只向前追加迁移 [migrations/0003_harden_audit_logs_truncate.sql](../migrations/0003_harden_audit_logs_truncate.sql)（新增语句级 `BEFORE TRUNCATE` 触发器 `trg_audit_logs_no_truncate`），未改动 `0001`/`0002`；
    - 同步更新 [apps/api/test/t0-foundation.integration.test.ts](../apps/api/test/t0-foundation.integration.test.ts)（含 `0003`、`9999_should_not_apply.sql` 与 `TRUNCATE` `42501` 断言）与 [scripts/restore-verify.sh](../scripts/restore-verify.sh)（`schema_migrations >= 3` 且校验 `UPDATE`/`DELETE`/`TRUNCATE` 触发器）；
    - 新增幂等最小权限置备模块 [apps/api/src/db/provision-app-role.ts](../apps/api/src/db/provision-app-role.ts)（注册 `db:provision-app-role`，非超级用户、非表属主、`REVOKE CREATE ON SCHEMA public`、`audit_logs` 严格仅 `SELECT, INSERT`、`schema_migrations` 仅 `SELECT`、业务表 CRUD + 序列 `USAGE, SELECT`，通过 PG `format(%I/%L)` 安全生成角色 DDL 并复核 `information_schema.role_table_grants`）；
    - 更新 [docker/Dockerfile](../docker/Dockerfile)（`CMD ["node", "dist/server.js"]`）、[docker/docker-compose.acceptance.yml](../docker/docker-compose.acceptance.yml)、[docker/docker-compose.prod.yml](../docker/docker-compose.prod.yml)、[.env.prod.example](../.env.prod.example)：拆分一次性 `migrate`/`migrate-acceptance` 服务执行 `migrate.js && provision-app-role.js`，运行时 `app`/`app-acceptance` 仅注入 `APP_DB_USER` / `APP_DB_PASSWORD`，绝不传入 `POSTGRES_PASSWORD`。
  - **m-01 ~ m-08 与 S-02**：
    - m-01 / m-03：[apps/api/src/services/dues.service.ts](../apps/api/src/services/dues.service.ts) 拦截 `commDate > today`（`沟通日期不能晚于今天`）与 `paidAt > today`（`到账日期不能晚于今天`）返回 `400 VALIDATION_ERROR`；前端 [RecordCommunicationDialog.tsx](../apps/web/src/components/RecordCommunicationDialog.tsx) 与 [DuesAssessmentDetailPage.tsx](../apps/web/src/pages/DuesAssessmentDetailPage.tsx) 为日期输入框设置 `max={today}` 与提交前校验；[apps/api/test/t6-payments-export.integration.test.ts](../apps/api/test/t6-payments-export.integration.test.ts) 将原 `2027-02/03` 未来测试到账日期调整为 `2026-02/03`（断言强度不变）；
    - m-02：[packages/contracts/src/enums.ts](../packages/contracts/src/enums.ts) 定义 `MAX_AMOUNT_FEN = 1_000_000_000`（1,000 万元），`AmountFenNonNegativeSchema` / `AmountFenPositiveSchema` / `YuanStringToFenSchema` 强制安全整数与上限校验，[packages/contracts/src/stats.ts](../packages/contracts/src/stats.ts)、[dues.ts](../packages/contracts/src/dues.ts)、[workbench.ts](../packages/contracts/src/workbench.ts) 对跨会员汇总/累计实收出口字段使用 `SafeAggregateAmountFenSchema` 防汇总溢出；
    - m-04：[packages/contracts/src/members.ts](../packages/contracts/src/members.ts) 为创建/编辑会员与新增联系人 `phone` 增加 `/^1[3-9]\d{9}$/` 校验（允许留空/null）；
    - m-05：新增 [packages/contracts/src/error-map.ts](../packages/contracts/src/error-map.ts) 并在 [packages/contracts/src/index.ts](../packages/contracts/src/index.ts) 与 [apps/api/src/app.ts](../apps/api/src/app.ts) 注册全局中文 `zhCnZodErrorMap`，消除全部 6 类英文 Zod 原文；
    - m-06：新增 [apps/web/src/lib/audit-display.ts](../apps/web/src/lib/audit-display.ts)（递归剥离/隐藏 `beforeJson`/`afterJson` 中全部 UUID 值字段与内嵌 UUID）并接入 [AdminAuditLogsPage.tsx](../apps/web/src/pages/AdminAuditLogsPage.tsx) 桌面与移动端展开视图，在 [apps/web/src/lib/format.ts](../apps/web/src/lib/format.ts) 补充 `ADMIN_BOOTSTRAPPED` 中文动作名，并在 [e2e/tests/a01-a15-acceptance.spec.ts](../e2e/tests/a01-a15-acceptance.spec.ts) 增加展开 `DUES_PAYMENT` 与 `MEMBER` 审计快照后的 `assertNoRawUuidVisible(page)` 断言；
    - m-07：新增 [apps/api/src/db/bootstrap-admin.ts](../apps/api/src/db/bootstrap-admin.ts) 并注册 `db:bootstrap-admin`（支持生产环境、无硬编码默认密码、TTY 隐蔽输入或 `BOOTSTRAP_ADMIN_PASSWORD`、`DEC-13` 生产 ≥10 位且 ≥3 类字符校验、事务咨询锁 + 活跃理事长存在即拒绝的一次性防线、写 `ADMIN_BOOTSTRAPPED` 审计、全链路兼容低权限 `chamber_app` 角色）；
    - m-08：[scripts/backup-prod.sh](../scripts/backup-prod.sh) 增加可选 `BACKUP_ALERT_WEBHOOK_URL` 失败退出脱敏 JSON 告警钩子；新增 [docker/ops/chamber-backup.cron.example](../docker/ops/chamber-backup.cron.example)、[docker/ops/chamber-backup.service](../docker/ops/chamber-backup.service)（`ExecStart` 中使用 `$${VAR}` 双美元符号转义避免 systemd 提前展开 bash 变量）、[docker/ops/chamber-backup.timer](../docker/ops/chamber-backup.timer) 与 [docker/ops/README-生产部署与运维手册.md](../docker/ops/README-生产部署与运维手册.md)；
    - 安全门禁收口（总控裁决）：[scripts/check-secrets.mjs](../scripts/check-secrets.mjs) 仅对只读 `reviews/` 目录下属于仓库保留虚构号段 `/^1380000\d{4}$/` 的示例号予以精确豁免，其余位置与号段严格阻断不变；
    - S-02：[dues.service.ts](../apps/api/src/services/dues.service.ts) 与 [DuesAssessmentDetailPage.tsx](../apps/web/src/pages/DuesAssessmentDetailPage.tsx) 将跨会员拆分冲突提示由“已被其他年度应缴记录使用”修正为“已被其他应缴记录使用”。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red 阶段**：先新增 4 组自动化失败测试（[packages/contracts/test/t9-remediation-contracts.test.ts](../packages/contracts/test/t9-remediation-contracts.test.ts)、[apps/web/test/audit-display.unit.test.ts](../apps/web/test/audit-display.unit.test.ts)、[apps/api/test/t9-trust-proxy-env.unit.test.ts](../apps/api/test/t9-trust-proxy-env.unit.test.ts)、[apps/api/test/t9-tl5-remediation.integration.test.ts](../apps/api/test/t9-tl5-remediation.integration.test.ts)）并运行确认全部失败：`parseTrustProxy` 缺失且 `TRUST_PROXY=true` 未被拦截、`MAX_AMOUNT_FEN` 缺失、非法手机号 `'abc'` 返回 `true`、Zod 缺字段返回英文 `"Required"`、`audit-display` 与 `bootstrap-admin`/`provision-app-role` 缺失；
  - **Green 阶段**：逐项实现并修复过程中暴露的两处真实技术细节（① Fastify 5.8+ 对裸 `trustProxy: number` 会 fail-closed 且 TS 类型不接受 `number`，改为显式 `TrustProxyFunction` 同时校验跳数与内网/回环代理源；② PostgreSQL `format()` 变参需 `$1::text, $2::text` 显式类型转换），全部 T9 新增单测与真实 PG `54331` 集成测试、全量回归与 E2E 全部转绿；
  - **Refactor 阶段**：补充 `isPrivateOrLoopbackIp` 与 `resolveFastifyTrustProxy` 边界单测并全量复跑门禁。
- 已验证（具体命令与实际结果）：
  - `pnpm test:coverage`：**PASS** — 22/22 测试文件、208/208 用例全绿，`packages/domain` 保持 **100% Stmts / 100% Branch / 100% Funcs / 100% Lines** 覆盖；
  - `python3 scripts/verify-golden-data.py`：**PASS** — `OK: All 113 Golden Data assertions verified across 8 rule suites.`；
  - `pnpm test:integration`（真实 PostgreSQL `54331`）：**PASS** — 9/9 测试文件、48/48 用例全绿（含 `t0` 3 迁移+`TRUNCATE` 42501、`t6` 调整后全绿、`t9` M-01/M-02/m-01~m-05/m-07/S-02 全部在真实 PG 与低权限角色 `chamber_app_t9` 下实测通过，且 `afterAll` 已清理临时测试角色）；
  - `pnpm test:e2e`（Playwright，桌面 + 390×844）：**PASS** — 24/24 用例全绿（含新增 T9 m-06 `MEMBER` 与 `DUES_PAYMENT` 审计详情展开零 UUID 断言，在 `TRUST_PROXY=1` 下通过）；
  - `pnpm lint`：**PASS**（0 errors, 0 warnings）；
  - `pnpm typecheck`：**PASS**（5 个 workspace 全绿）；
  - `pnpm build`：**PASS**（`domain`、`contracts`、`api`、`web` 全部编译成功）；
  - `pnpm check:licenses`：**PASS**（177 生产依赖 / 440 全部依赖，零新增第三方依赖，`pnpm-lock.yaml` 未修改）；
  - `bash -n scripts/backup-prod.sh scripts/restore-verify.sh`：**PASS**（`BASH_SYNTAX_OK`）；
  - `pnpm check:secrets`：**PASS**（整仓扫描 206 个文件，`No secrets, private keys, or unmasked phone numbers detected`）。
- 未验证项及原因：
  1. **独立验收环境彻底重建、验收库现场 M-01/M-02 实测与现场加密备份+空库恢复演练**：执行 `docker compose -f docker/docker-compose.acceptance.yml down -v && docker compose -f docker/docker-compose.acceptance.yml up -d --build --wait` 时，宿主机 unsandboxed 权限确认弹窗等待 60 秒超时未获用户响应；按安全规范未绕行重试，需由总控或用户在权限确认后执行验收环境重建、种子灌入、M-01/M-02 现场核验与备份恢复演练。
  2. **`scripts/backup-prod.sh` 失败告警钩子 `BACKUP_ALERT_WEBHOOK_URL` 真实 HTTP 投递**：已通过 `bash -n` 静态语法检查与代码审查，未在外部 Webhook 端点实测 HTTP 投递。
  3. **`bootstrap-admin.ts` 交互式 TTY 隐藏回显密码提示**：核心业务逻辑（强口令校验、低权限角色兼容、审计留痕、二次拒绝、登录成功）已在真实 PG `54331` T-L2 集成测试中完整实测通过；TTY 原始终端键盘交互未在真实 PTY 中手测。
- 涉及的默认口径编号：`DEC-06`、`DEC-07`、`DEC-12`、`DEC-13`
- 共享契约 / 数据迁移 / 依赖变更说明：
  - **共享契约**：`@chamber/contracts` 新增 `MAX_AMOUNT_FEN`、`SafeAggregateAmountFenSchema`、`CN_MOBILE_PHONE_RE`、`zhCnZodErrorMap`、`registerChineseZodErrorMap`，并在包入口自动注册全局中文错误映射；
  - **数据迁移**：只向前追加 `migrations/0003_harden_audit_logs_truncate.sql`（历史迁移 `0001`/`0002` 零改动）；
  - **第三方依赖**：**零新增**，`pnpm-lock.yaml` 零变更。
- 发现但未处理的其他问题：
  - 原 `pnpm check:secrets` 在只读归档报告 `reviews/T-L5-独立黑盒终验报告-2026-12-08.md` 第 37/139 行命中的仓库保留虚构演示号段（`1380000xxxx` 掩码为 `138****1002`、`138****5555`），已按总控裁决在 `scripts/check-secrets.mjs` 做最严格目录+号段限定豁免并复测通过；无其他遗留阻塞项。

## 审核结论（Gemini 总控，2026-12-08）
- Diff 与红线检查：
  - 逐行审查 T9 全部 28 个修改与新增文件，确认 `docs/`、`specs/`、`reviews/`、`migrations/0001_init_schema.sql`、`migrations/0002_seed_roles_and_defaults.sql`、`pnpm-lock.yaml` **零越界改动**；
  - 过程审核发现并即时收口两处小项：① 修复 `docker/ops/chamber-backup.service` 第 11 行 systemd `ExecStart` 变量展开转义（改为 `$${...}` 交由 bash 展开 `EnvironmentFile`）；② 总控裁决在 `scripts/check-secrets.mjs` 中为只读目录 `reviews/` 内官方保留虚构演示号段 `/^1380000\d{4}$/` 增加精确限定豁免，保持独立 Claude 终验报告原文只读不动，且不放宽任何真实手机号检测；
  - 全部红线合规：`pnpm check:licenses` 177 prod / 440 total 零传染性许可、`pnpm check:secrets` 206 文件 PASS、生产模板强制 `APP_ENV=production` / `AUTH_CAPTCHA_MODE=always` / `TRUST_PROXY=1` / `AUTH_COOKIE_SECURE=true` / 双数据库账号分离。
- 独立复算 / 抽查结果：
  - **T-L1**：`pnpm test:coverage` → `22 files / 208 tests passed`，`packages/domain` 全部 13 文件保持 `100% Stmts / 100% Branch / 100% Funcs / 100% Lines`；`python3 scripts/verify-golden-data.py` → `113/113 PASS`；
  - **T-L2**：`pnpm test:integration`（真实 PostgreSQL `54331`）→ `9 files / 48 tests passed (16.93s)`，涵盖 M-01 启动门禁与伪造 XFF 防绕过、M-02 `0003` `TRUNCATE` `42501` 拦截 + `chamber_app_t9` 低权限角色 `audit_logs` 仅 `INSERT/SELECT` 与全链路 API 畅通、m-01~m-05、m-07 生产一次性 `bootstrap-admin`、S-02 拆分提示文案；
  - **T-L3**：`pnpm test:e2e` → `24 passed (26.9s)`，全量覆盖 A01–A15、T2–T7 冒烟与新增 m-06 审计快照展开零 UUID 回归；
  - **T-L4**：`pnpm lint`（0 errors）、`pnpm typecheck`（5 workspaces 全绿）、`pnpm build`（Web 最大 chunk `293.25 kB`）、`pnpm check:licenses`（PASS）、`pnpm check:secrets`（206 files PASS）、`bash -n scripts/backup-prod.sh scripts/restore-verify.sh`（PASS）；
  - **独立验收环境彻底重建与现场实测**：
    - `docker compose -f docker/docker-compose.acceptance.yml down -v` + `up -d --build --wait` → `postgres-acceptance`、`app-acceptance`、`nginx-acceptance` 全部 Healthy，`migrate-acceptance` 正常 `Exited (0)`；
    - **M-02 实测**：`docker inspect chamber-b-app-acceptance` 确认 `DATABASE_URL` 仅使用 `chamber_app` 且运行时环境变量不含任何 `POSTGRES_` 管理员凭据；直查 `chamber-b-postgres-acceptance` 确认 `schema_migrations` 为 3 条（`0001`–`0003`）、`chamber_app` 为 `rolsuper=f / rolcreatedb=f / rolcreaterole=f`、`audit_logs` 属主为 `chamber_acceptance`、`role_table_grants` 对 `audit_logs` 严格仅有 `INSERT` 与 `SELECT`、`pg_trigger` 同时存在 `trg_audit_logs_no_update_delete` 与 `trg_audit_logs_no_truncate`；
    - **M-01 实测**：经 Nginx `http://localhost:13100/api/v1/auth/login` 发送伪造 `X-Forwarded-For: 203.0.113.77`，审计日志记录真实网关 IP `192.168.97.1`（绝非伪造值）；触发第 10 次 `429 RATE_LIMITED` 后，连续旋转伪造 `X-Forwarded-For`（`10.99.1.1` / `203.0.113.88` / `198.51.100.99`）全部稳定返回 `429 RATE_LIMITED`；
    - **加密备份与恢复演练**：实跑 `scripts/backup-prod.sh` + `scripts/restore-verify.sh` 完成 AES-256 加密备份、SHA-256 校验、独立临时空库全量恢复、`schema_migrations=3` 校验及 `audit_logs` `UPDATE`/`DELETE`/`TRUNCATE` 触发器验证通过，并清理临时演练目录；
    - 实测完毕后再次重置验收环境并灌入干净初始虚构数据集（`users(+6), members(+21), assessments2026(+21), 2027=0, payments(+13), comms(+6)`），`GET http://localhost:13100/api/v1/health` 返回 `200 {"data":{"status":"ok","db":"up"}}`。
- 结论：**通过**（M-01、M-02 与 m-01~m-08、S-02 全部完成闭环修复与验证，提交至 `dev/m1` 并移交独立 Claude 执行 Gate 3 回归关闭）

## 独立终验回归关闭记录（Gate 3 放行，2026-12-09）
- 复验依据：[T-L5-回归复验报告-2026-12-08.md](../reviews/T-L5-回归复验报告-2026-12-08.md)（独立 Claude 只读黑盒回归，被测基线 `dev/m1` @ `9271ee6`）
- 逐项关闭状态：**Major 2 项（M-01、M-02）、Minor 8 项（m-01 ~ m-08）及风格意见 S-02 全部实测验证关闭**；`chamber_app` 低权限角色下核心业务读写与 2026/2027 双年度财务恒等式、工作台提醒复算零差异、零权限异常。
- Gate 3 结论：**✅ 通过（0 Blocker / 0 Major）** — 达到《开发流程与验收规范》阶段 4 放行标准，移交用户人工合并 `main` 并打 `v0.1.0` 发版标签。
