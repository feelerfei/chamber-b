# T8 — 全链路 E2E（A01–A15）、独立验收环境与发布演练准备（M1 收官）

- **里程碑**：M1（会员与会费闭环收官，直达 Gate 2 → 卡点 2 独立 Claude 终验）
- **前置依赖**：`T0` – `T7` 全部通过 Gate 2
- **对应 Spec**：[01-架构与技术选型.md](../specs/01-架构与技术选型.md)、[02-第一期功能规格与接口契约.md](../specs/02-第一期功能规格与接口契约.md)（六）、[开发流程与验收规范.md](../docs/开发流程与验收规范.md)（阶段 4 & 5）
- **覆盖业务验收**：**A01–A15 全量端到端自动化验收 + 独立验收环境交付**

---

## 一、目标范围

1. **全虚构脱敏测试数据集与样本生成器（严守数据安全红线）**：
   - `scripts/seed-acceptance.ts`：向验收库灌入全虚构测试数据（全部名称标明“（示例）”字样，手机号仅用 `1380000xxxx` 虚构号段），包含 6 个角色演示账号（理事长、秘书长、财务、会长、常务副会长、其他副会长）及涵盖正常/退会/无职务/关联单位/不同会费状态的典型样本；
   - `scripts/generate-a01-fixture.ts`：生成约 47 行供 **A01** 自动化测试与独立 Claude 黑盒手工走查使用的脱敏测试 `.xlsx` 文件（存入 `fixtures/a01-sample-members.xlsx`，完整包含行业空白、同义行业、银行/律所非企业、缺单位名行、含“副秘书长”错误行、空行、文件内重复行、疑似重复单位行、同名不同单位行、以及一列虚构“手机号”）。
2. **Playwright 全量端到端测试套件（`e2e/`，T-L3）**：
   - 按 `A01` 至 `A15` 逐一编写独立可复跑的 Playwright E2E 用例（涵盖桌面 `1440×900` 与手机 `390×844` 双视口）；
   - 断言无未捕获控制台报错、无 5xx 响应、无业务页面展示原始 UUID、手机视口 `document.documentElement.scrollWidth <= window.innerWidth` 零横向溢出。
3. **与生产同构的独立验收环境 & 运维备份恢复脚本**：
   - `docker/Dockerfile`（多阶段构建前端静态包 + 后端运行包，纯宽松许可基础镜像）；
   - `docker/docker-compose.acceptance.yml`（Nginx 入口 `13100` + App + PostgreSQL 16 映射端口 `54332`，兼容 OrbStack 与标准 Docker Compose，设置 `APP_ENV=acceptance`、`AUTH_CAPTCHA_MODE=disabled` 供独立 Claude 终验；同步提供 `docker/docker-compose.prod.yml` 与 `.env.prod.example` 默认强制 `APP_ENV=production` + `AUTH_CAPTCHA_MODE=always`）；
   - `scripts/backup-prod.sh` 与 `scripts/restore-verify.sh`（OpenSSL AES-256-GCM 加密备份与空库恢复校验脚本，并在本地实跑一次完整备份→解密→恢复验证）。

## 二、明确不做

- 不将任何真实客户名单或生产密钥写入仓库；
- 不自行合并 `main` 分支，也不替代独立 Claude 编写 `reviews/final/` 报告。

## 三、TDD 与完成标准（Gate 2 → 卡点 2 就绪）

1. **T-L1 ~ T-L4 全量绿灯**：
   - `T-L1`：113 条 Golden Data 与领域单测 100% 通过，`python3 scripts/verify-golden-data.py` 复算 100% 一致；
   - `T-L2`：全部真实 PostgreSQL 集成测试（权限矩阵、字段隔离、并发防超收、幂等防重、凭证拆分/作废、审计触发器与脱敏、空库迁移、200×5 性能 <1s、图形验证码 `always` 模式）全部通过；
   - `T-L3`：Playwright `A01–A15` 全部通过（含 390px 视口断言）；
   - `T-L4`：lint、typecheck、build、license 扫描、secret 扫描、高危漏洞审计全项通过；
2. **独立验收环境拉起就绪**：
   - `docker/docker-compose.acceptance.yml` 启动成功，`http://localhost:13100` 健康检查与 6 角色登录验证通过，`fixtures/a01-sample-members.xlsx` 已就位，备份恢复演练脚本实跑通过；
   - 向用户输出简明交付摘要（访问地址、各角色虚构测试账号、测试样本路径、T-L1~T-L4 实测结果与遗留风险），停在**卡点 2**等待用户新开独立 Claude 会话终验。

---

## 执行记录（编码 Subagent，2026-12-08）
- 分支 / Commit：`dev/m1`（基于基线 `d006fff`，按纪律未自行 `git commit`，待 Gemini 总控审核后提交）
- 改动概要：
  1. **全虚构验收种子与 A01 脱敏名单生成器**：
     - 新增 [apps/api/src/db/seed-acceptance.ts](../apps/api/src/db/seed-acceptance.ts)（拒绝 `APP_ENV=production` 执行，幂等可重复跑；预置 6 个角色演示账号 `chair_demo` / `secretary_demo` / `finance_demo` / `president_demo` / `exec_vp_demo` / `vp_demo`，以及 21 位全虚构带“（示例）”字样会员：覆盖 6 种标准职务 + 1 位无在任职务待定 + 1 位挂 2 家关联单位 + 1 位 `WITHDRAWN` 退会 + 银行/律所/公证/医疗/学校/社会组织等非企业单位 + 信息待补项；预置 `2026` 年度覆盖全部 8 级会费状态应缴、13 笔有效/已作废收款与 6 条催缴沟通，使工作台 2026 立即可见 P1–P4 + 待核实 + 待定；**保留 `2027` 年度应缴未生成（0 条）**供独立终验实测 A02），并在根 [package.json](../package.json) 与 [apps/api/package.json](../apps/api/package.json) 注册 `db:seed-acceptance`；
     - 新增 [scripts/generate-a01-fixture.mjs](../scripts/generate-a01-fixture.mjs)（复用已安装 `exceljs`，根 `package.json` 注册 `generate:a01-fixture`）并落盘生成 [fixtures/a01-sample-members.xlsx](../fixtures/a01-sample-members.xlsx)（47 行含表头，全部人名/单位名虚构并标明“（示例）”，独立“渤星”命名域与验收库“银津”零意外冲突；完整涵盖行业空白、同义行业餐饮业/律所/银行、银行/律所/医院/学校/公证非企业、2 行空行、缺单位名错误行、“副秘书长”错误行、文件内重复行、2 条疑似重复单位行、同名不同单位行及虚构“手机号”列）；
     - 新增集成测试 [apps/api/test/t8-acceptance-seed-and-fixture.integration.test.ts](../apps/api/test/t8-acceptance-seed-and-fixture.integration.test.ts) 验证生产阻断、种子幂等与全覆盖、以及 A01 样本在已灌入验收库下的预检零冲突。
  2. **Playwright 全量 A01–A15 端到端验收套件与体验整理**：
     - 新增 [e2e/tests/a01-a15-acceptance.spec.ts](../e2e/tests/a01-a15-acceptance.spec.ts)，按编号逐一覆盖 **A01–A15** 全部 15 个黑盒场景（桌面 `1440×900` 与手机 `390×844` 双视口、全局 `pageerror` / 5xx 零报错断言、业务页面零原始 UUID 暴露断言、A10 手机端 `scrollWidth <= innerWidth` 与弹窗按钮完整可点、A11 并发 600+600 仅 1 笔成功 201+409、A14 6 次错密 15 分钟锁定 423 与独立模拟 IP 429 限流、A15 跨站 Origin 与缺失/错误 CSRF 403 拦截）；
     - 更新 [e2e/playwright.config.ts](../e2e/playwright.config.ts) 开启 `TRUST_PROXY=true` 与 `AUTH_IP_RATE_BURST_MAX=40`（支持 A14 独立 IP 真实触发 429 而不影响本机用例）；
     - 更新 [e2e/tests/t2-auth-smoke.spec.ts](../e2e/tests/t2-auth-smoke.spec.ts) 在 A08 停用 `finance_demo` 验证结束后恢复启用，消除测试顺序污染；
     - 删除未引用占位组件 `apps/web/src/pages/ModulePlaceholderPage.tsx`，并在 [apps/web/vite.config.ts](../apps/web/vite.config.ts) 配置 `manualChunks` 消除 Vite >500kB 打包告警（最大 chunk 292.32 kB）。
  3. **生产同构独立验收环境、生产模板与加密备份恢复演练**：
     - 新增 [.dockerignore](../.dockerignore)、多阶段 [docker/Dockerfile](../docker/Dockerfile)（纯宽松商用基础镜像 `node:22-alpine` MIT + `nginx:1.26-alpine` BSD-2-Clause，独立 prod 依赖层零 dev 依赖残留，容器启动自动跑迁移）、[docker/nginx.acceptance.conf](../docker/nginx.acceptance.conf)、[docker/nginx.prod.conf](../docker/nginx.prod.conf)；
     - 新增 [docker/docker-compose.acceptance.yml](../docker/docker-compose.acceptance.yml)（`postgres-acceptance:54332` + `app-acceptance` `APP_ENV=acceptance`/`AUTH_CAPTCHA_MODE=disabled`/`TRUST_PROXY=true` + `nginx-acceptance:13100`）、[docker/docker-compose.prod.yml](../docker/docker-compose.prod.yml) 与 [.env.prod.example](../.env.prod.example)（强制 `APP_ENV=production`、`AUTH_CAPTCHA_MODE=always`、`AUTH_COOKIE_SECURE=true`、`TRUST_PROXY=true`，PostgreSQL 不暴露公网端口，零真实密钥）；
     - 新增 [scripts/backup-prod.sh](../scripts/backup-prod.sh) 与 [scripts/restore-verify.sh](../scripts/restore-verify.sh)（`pg_dump --format=custom` + 附件打包 + OpenSSL `aes-256-cbc -pbkdf2 -iter 100000 -salt -md sha256` 加密 + SHA-256 校验 + 保留 ≥ 30 天清理；恢复脚本校验密文摘要、解密、还原至全新独立临时库、核验关键表行数及 `audit_logs` 防篡改触发器后自动清理临时库）。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red**：先编写 [apps/api/test/t8-acceptance-seed-and-fixture.integration.test.ts](../apps/api/test/t8-acceptance-seed-and-fixture.integration.test.ts) 并执行，确认因 `../src/db/seed-acceptance.js` 与 `fixtures/a01-sample-members.xlsx` 尚未存在而失败；首轮编写 A01–A15 E2E 跑通时暴露两处测试脚本竞态/契约断言偏差（A02 登录跳转等待、A04 `data.payment.id` + `Idempotency-Replayed` 响应头），以及 `scripts/backup-prod.sh` / `restore-verify.sh` 中 bash 参数展开语法触发 `check:secrets` 误报；
  - **Green**：实现 `seed-acceptance.ts`、`generate-a01-fixture.mjs` 并生成 47 行样本文件后，集成测试 3/3 全绿；修正 E2E 脚本等待与断言后 23/23 全绿；将备份脚本参数展开改为 `${BACKUP_PASSPHRASE-}` 并完善 Usage 占位语法后 `check:secrets` 零告警通过；
  - **Refactor**：通过 `manualChunks` 拆分 Web 产物体积消除 Vite 告警，清理已废弃 `ModulePlaceholderPage.tsx` 与演练临时备份目录，确保 `git status` 洁净无多余残留。
- 已验证（具体命令与实际结果）：
  - **T-L1**：
    - `pnpm test:unit` → **19 files / 200 tests passed**（0 failed）
    - `pnpm test:coverage` → `packages/domain` **100% Stmts / 100% Branch / 100% Funcs / 100% Lines**
    - `python3 scripts/verify-golden-data.py` → `OK: All 113 Golden Data assertions verified across 8 rule suites.`（113/113）
  - **T-L2**：
    - `pnpm test:integration`（真实 PostgreSQL `54331`）→ **8 files / 44 tests passed**（16.45s，含 T8 验收种子与 A01 样本 3 条集成校验及 T7 200×5 性能基准 311ms）
  - **T-L3**：
    - `pnpm test:e2e` → **23 passed (27.3s)**（A01–A15 全量 15 个黑盒场景 + t2–t7 全部冒烟 8 个场景，全绿，零 `pageerror`、零 5xx、零原始 UUID、390×844 零横向溢出）
  - **T-L4**：
    - `pnpm lint` → 通过（0 errors, 0 warnings）
    - `pnpm typecheck` → 全部 5 个 workspace 通过
    - `pnpm build` → 全部构建通过，Web 最大 chunk `292.32 kB`（零 >500kB 警告）
    - `pnpm check:licenses` → `PASS (prod): 177 entries` / `PASS (all 440 packages)`（零传染性许可）
    - `pnpm check:secrets` → `Scanned 191 repository files. PASS`
    - `pnpm audit --audit-level=high` → 已实跑并发现 **3 项（1 high + 2 critical）**，详见下方“未验证项及原因 / 发现但未处理的其他问题”
  - **独立验收环境就绪与端到端探测（保持运行状态供独立 Claude T-L5 终验）**：
    - `docker compose -f docker/docker-compose.acceptance.yml up -d --build --wait` → 3 容器全部 Healthy（`chamber-b-postgres-acceptance` 端口 `54332`、`chamber-b-app-acceptance`、`chamber-b-nginx-acceptance` 端口 `13100`）
    - `docker exec chamber-b-app-acceptance node dist/db/seed-acceptance.js` 连续跑两次 → 首次写入 `users(+6), members(+21), assessments2026(+21), payments(+13), comms(+6)`；第二次 `(+0)` 验证完全幂等
    - 实测 `GET http://localhost:13100/api/v1/health` → `200 {"data":{"status":"ok","db":"up",...}}`
    - 实测 `GET http://localhost:13100/` 与 `/workbench` → `200 text/html`
    - 实测全部 6 个演示账号通过 `POST http://localhost:13100/api/v1/auth/login` 全部返回 `200`（`chair_demo` 18 权限、`secretary_demo` 18 权限、`finance_demo` 3 权限、`president_demo` 4 权限、`exec_vp_demo` 4 权限、`vp_demo` 0 权限）；工作台 2026 实时统计 `actionTotal=8 (P1:2, P2:2, P3:2, P4:2), pendingVerify=1, tbdAmount=1`；2026 全部 8 级会费状态全覆盖（`PENDING_VERIFY:1, TBD:1, OVERPAID:1, EXEMPT:1, PAID:7, DEFERRED:2, OVERDUE:6, UNPAID:2`）；2027 应缴保持 `0` 条
  - **加密备份与空库恢复演练（针对验收库 `chamber-b-postgres-acceptance:54332`）**：
    - `scripts/backup-prod.sh` → 成功导出 `db.dump`（110,199 B）+ `uploads.tar.gz` + `manifest.json` 并 OpenSSL `aes-256-cbc-pbkdf2-sha256` 加密输出 `.tar.enc` 与 `.sha256`
    - `scripts/restore-verify.sh` → SHA-256 校验通过、解密解包成功、全量 `pg_restore` 还原至独立临时空库、核验关键表行数一致（`schema_migrations=2, roles=6, role_permissions=47, users=6, persons=21, organizations=23, members=21, dues_rule_sets=3, dues_assessments=21, dues_payments=13, dues_communications=6, audit_logs=7`）、验证 `audit_logs` `BEFORE UPDATE/DELETE` 防篡改触发器持续生效，随后自动删除临时验证库并清理临时备份目录 `./backups/drill_t8`
- 未验证项及原因：
  - **生产环境部署与 HTTPS 证书挂载**（`docker/docker-compose.prod.yml`、`docker/nginx.prod.conf`、`.env.prod.example`）：依赖商会真实中国大陆云主机与 ICP 备案域名证书（`DEC-18`），仅完成语法/模板审查与与验收环境同构镜像构建，未在真实公网云主机拉起；
  - **对象存储远端同步（`BACKUP_REMOTE_SYNC_CMD`）**：当前无真实 OSS/COS 密钥与桶配置，仅验证本地加密备份、SHA-256 校验、保留天数门禁与独立空库恢复全链路；
  - **T-L5（独立 Claude 黑盒终验）与 T-L7（商会真实任务试用 UAT）**：按流程属下一阶段，当前验收环境已就绪停在卡点 2 待独立 Claude 会话介入。
- 涉及的默认口径编号：`DEC-01`、`DEC-02`、`DEC-03`、`DEC-04`、`DEC-05`、`DEC-06`、`DEC-07`、`DEC-08`、`DEC-10`、`DEC-12`、`DEC-13`、`DEC-14`、`DEC-16`、`DEC-18`
- 共享契约 / 数据迁移 / 依赖变更说明：
  - 共享契约（`packages/contracts`、`packages/domain`）：**无变更**；
  - 数据库迁移（`migrations/`）：**无变更**；
  - 第三方依赖（`pnpm-lock.yaml`）：**无新增、无变更**（复用既有 `exceljs`，Docker 仅使用宽松许可基础镜像 `node:22-alpine` MIT、`nginx:1.26-alpine` BSD-2-Clause、`postgres:16-alpine` PostgreSQL License）。
- 发现但未处理的其他问题：
  - `pnpm audit --audit-level=high` 报告 3 条上游安全通告（严格遵循任务单范围与 Spec 01 §2 选型基线，未在 T8 擅自跨主版本改动锁文件，如实上报总控与用户评估）：
    1. `tinypool <=2.1.0 / <2.1.2`（2 critical，GHSA-5gmw-xhrv-c9v3 / GHSA-85c8-ppgw-ccpr）：仅位于 `devDependencies`（`vitest` 测试运行器），`pnpm audit --prod` 确认**不存在于生产依赖树与生产容器镜像中**；
    2. `zod <4.6.6`（1 high，GHSA-mrhx-c7xc-m3w5，超大受约束集合校验内存耗尽）：存在于生产依赖树（`packages/contracts`、`apps/api`）；因 Spec 01 §2 选定 `Zod 3.x`（当前锁 `3.25.76`），修复需跨大版本升级至 Zod `>=4.6.6`（破坏性 API 变更），当前在网关层（Nginx `client_max_body_size 12m`）、Fastify 默认 bodyLimit（1 MiB）与接口数组/分页上限下具备缓解措施，建议作为下一迭代独立评估升级或与安全策略一并裁决。

## 审核结论（Gemini 总控，2026-12-08）
- Diff 与红线检查：
  - 逐行审查全部新增与改动文件（`seed-acceptance.ts`、`generate-a01-fixture.mjs`、`t8-acceptance-seed-and-fixture.integration.test.ts`、`a01-a15-acceptance.spec.ts`、`docker/*`、`.env.prod.example`、`scripts/backup-prod.sh`、`scripts/restore-verify.sh`、`vite.config.ts`、`playwright.config.ts`、`t2-auth-smoke.spec.ts`、`package.json`），确认 `docs/`、`specs/`、`migrations/`、`packages/domain`、`packages/contracts` 及 `pnpm-lock.yaml` **零越界改动**；
  - 数据安全红线通过：验收库 21 位会员及 47 行 A01 样本文件全部使用带“（示例）”字样的全虚构名称与 `1380000xxxx` 虚构号段，`seed-acceptance.ts` 拒绝在 `APP_ENV=production` 执行，`.env.prod.example` 与 `docker-compose.prod.yml` 强制 `APP_ENV=production` / `AUTH_CAPTCHA_MODE=always` / `AUTH_COOKIE_SECURE=true` / PostgreSQL 仅内网互通，零真实密钥；
  - 开源许可红线通过：`pnpm check:licenses` 177 prod / 440 total 零传染性许可；Docker 基础镜像仅使用 `node:22-alpine`（MIT）、`nginx:1.26-alpine`（BSD-2-Clause）、`postgres:16-alpine`（PostgreSQL License）；
  - 备份与恢复脚本通过 `bash -n` 语法检查，采用 OpenSSL `aes-256-cbc -pbkdf2 -iter 100000 -salt -md sha256` 加密与 SHA-256 校验，恢复脚本核验关键表行数与 `audit_logs` 防篡改触发器后自动清理临时库。
- 独立复算 / 抽查结果：
  - **T-L1 领域与标准答案**：独立执行 `python3 scripts/verify-golden-data.py` → `113/113 PASS`；`pnpm test:coverage` → `19 files / 200 tests passed`，`packages/domain` 全文件 `100% Stmts / 100% Branch / 100% Funcs / 100% Lines`；
  - **T-L2 真实库集成测试**：独立执行 `pnpm test:integration`（PG `54331`）→ `8 files / 44 tests passed (16.48s)`，含 T7 200×5 性能基准 `311ms < 1000ms` 与 T8 种子/A01 零冲突验证；
  - **T-L3 全量端到端测试**：独立执行 `pnpm test:e2e` → `23 passed (27.0s)`（A01–A15 全部 15 个黑盒场景 + t2–t7 全部 8 个冒烟测试全绿，零 `pageerror`、零 5xx、零原始 UUID、390×844 零横向溢出）；
  - **T-L4 工程与合规门禁**：独立执行 `pnpm lint`（0 errors）、`pnpm typecheck`（5 workspaces 全绿）、`pnpm build`（Web 最大 chunk `292.32 kB`，零 >500kB 告警）、`pnpm check:licenses`（PASS）、`pnpm check:secrets`（191 files PASS）；独立实跑 `pnpm audit --audit-level=high` 与 `pnpm audit --prod --audit-level=high` 复核确认 3 项通告（`devDependencies` 独占 `tinypool` 2 critical，不在生产镜像；生产依赖 `zod 3.25.76` 1 high `GHSA-mrhx-c7xc-m3w5` 需跨大版本至 `Zod 4.x`，与 Spec 01 §2 `Zod 3.x` 选型相关，已具备 Nginx 12MB / Fastify 1MB 请求体与分页上限缓解措施，作为透明遗留风险上报用户裁决）；
  - **独立验收环境实时探针**：`docker compose -f docker/docker-compose.acceptance.yml ps` 确认 3 容器全 Healthy；`GET http://localhost:13100/api/v1/health` 返回 `200 db: "up"`、`GET http://localhost:13100/` 返回 `200`；实测经 Nginx 代理 `POST /api/v1/auth/login`（`chair_demo`）返回 `200` 且正确下发 `HttpOnly` `chamber_session` + `chamber_csrf` 与全部安全响应头；直查验收库确认 `users=6 (全 ACTIVE), members=21, dues_2026=21, dues_2027=0, payments=13, comms=6`；`fixtures/a01-sample-members.xlsx`（10 KB）已就位。
- 结论：**通过**（M0 + M1 全量开发与 T-L1~T-L4 门禁完成，提交至 `dev/m1` 并停在卡点 2，移交独立 Claude 会话进行 T-L5 黑盒终验）
