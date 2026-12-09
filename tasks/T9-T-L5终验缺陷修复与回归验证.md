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
