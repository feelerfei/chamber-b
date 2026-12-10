# 生产环境部署与运维手册（天津市宁夏商会会员管理与服务系统）

> **适用版本**：M1 + M2（会员会费闭环 + 第二期 AI 助手，含 T9 安全运维加固与 M2 预算熔断）
> **部署形态**：中国大陆单机云主机（阿里云 ECS / 腾讯云 CVM，Ubuntu 24.04 LTS）+ Docker Compose + Nginx + PostgreSQL 16
> **安全红线**：严禁将真实 `.env.prod`、数据库口令、TLS 私钥或真实会员名单提交至 Git 仓库。

---

## 一、前置准备与宿主机目录规划

1. **云主机与合规基线（DEC-18）**：
   - 推荐配置：2 核 4G、40G+ SSD，部署于商会名下中国大陆云账号；
   - 域名已完成 ICP 备案，并准备正式 TLS 证书（`fullchain.pem` 与 `privkey.pem`）；
   - 防火墙/安全组仅对外开放 `80/tcp`（自动 301 跳转 HTTPS）与 `443/tcp`，**严禁对外暴露 PostgreSQL 5432 端口或后端 API 13001 端口**。
2. **创建宿主机受保护持久化目录（位于 Web 根目录之外）**：
   ```bash
   sudo mkdir -p /var/lib/chamber/pgdata /var/lib/chamber/uploads /etc/chamber/certs /var/backups/chamber
   sudo chmod 700 /var/lib/chamber/pgdata /var/lib/chamber/uploads /etc/chamber/certs /var/backups/chamber
   ```
3. **部署代码目录**：推荐将仓库部署在 `/opt/chamber-b`。

---

## 二、配置 `.env.prod`（严格双数据库账号隔离）

复制模板并设置严格文件权限：

```bash
cd /opt/chamber-b
cp .env.prod.example .env.prod
chmod 600 .env.prod
```

编辑 `.env.prod`，**必须替换全部 `replace_with_*` 占位值**，重点核对以下安全项：

| 配置项 | 用途与安全要求 |
| --- | --- |
| `APP_ENV=production` | 强制生产安全门禁：禁止关闭图形验证码（DEC-12）、禁止 `TRUST_PROXY=true`（M-01） |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` | **迁移与备份管理员账号**：仅用于一次性 `migrate` 容器建表/置备角色及加密备份脚本，**绝不注入运行时 `app` 容器** |
| `APP_DB_USER=chamber_app` / `APP_DB_PASSWORD` | **运行时最小权限角色（Spec 03 §27）**：非超级用户、非表属主；业务表 CRUD、`schema_migrations` 只读、`audit_logs` **仅 `SELECT, INSERT`** |
| `APP_ALLOWED_ORIGINS` | 填写商会已备案正式 HTTPS 域名（如 `https://chamber.example.cn`），用于 CSRF 同源校验 |
| `AUTH_CAPTCHA_MODE=always` | 生产公网登录强制图形验证码防刷 |
| `AUTH_COOKIE_SECURE=true` | 强制 `HttpOnly + Secure + SameSite=Lax` Cookie |
| `TRUST_PROXY=1` | 单层 Nginx 反向代理固定信任 1 跳（严禁设为 `true`） |
| `BACKUP_PASSPHRASE` | 独立高强度备份加密口令（与数据库口令分离，妥善离线保管） |
| `BACKUP_ALERT_WEBHOOK_URL` | 可选：企微/钉钉/飞书或监控平台 Webhook，备份异常退出时发送脱敏告警 |

---

## 三、Nginx 反向代理配置与云 SLB/WAF 透传说明

1. 编辑 `docker/nginx.prod.conf`：将 `server_name _;` 替换为正式备案域名，并确认 `/etc/chamber/certs/fullchain.pem` 与 `privkey.pem` 已就位。
2. **默认单层代理（公网 → Nginx → API）**：
   - `nginx.prod.conf` 已配置 `proxy_set_header X-Forwarded-For $remote_addr;`，直接覆盖客户端传入的任意伪造 `X-Forwarded-For` 头；
   - API 侧配合 `TRUST_PROXY=1`，双重防御确保限流键与审计来源 IP 不可伪造。
3. **如前端另有云厂商 SLB / WAF（公网 → SLB/WAF → Nginx → API）**：
   - 在 `nginx.prod.conf` 的 `443 ssl` server 块中取消注释并填写云厂商实际回源网段：
     ```nginx
     set_real_ip_from 100.64.0.0/10;   # 替换为实际 SLB/WAF 回源网段 CIDR
     real_ip_header X-Forwarded-For;
     real_ip_recursive on;
     ```
   - Nginx 经 `ngx_http_realip_module` 将 `$remote_addr` 还原为真实公网客户端 IP 后，再以 `proxy_set_header X-Forwarded-For $remote_addr;` 覆盖透传给后端 API，API 侧仍保持 `TRUST_PROXY=1` 即可。

---

## 四、首次启动、自动迁移与最小权限校验

```bash
cd /opt/chamber-b
docker compose --env-file .env.prod -f docker/docker-compose.prod.yml up -d --build --wait
```

编排启动顺序说明：
1. `postgres` 启动并通过健康检查；
2. 一次性初始化服务 `migrate` 自动执行 `node dist/db/migrate.js && node dist/db/provision-app-role.js`（执行向前追加迁移 `0001`→`0004`，含 `audit_logs` `BEFORE TRUNCATE` 触发器与 M2 AI 助手四张业务表，并幂等创建/收紧 `chamber_app` 角色权限），完成后退出（状态 `Exited (0)`）；
3. `app` 服务待 `migrate` 成功退出后，仅持 `APP_DB_USER` / `APP_DB_PASSWORD` 启动；
4. `nginx` 待 `app` 健康后启动。

**上线前只读核验命令（验证 M-02 双账号与最小权限生效）**：

```bash
source .env.prod
# 1. 确认运行时 app 容器环境变量不含 POSTGRES_PASSWORD
docker inspect chamber-b-app-prod --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E 'DATABASE_URL|POSTGRES_'

# 2. 确认 chamber_app 非超级用户且对 audit_logs 仅有 INSERT, SELECT
docker exec chamber-b-postgres-prod psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -c \
  "SELECT rolname, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname='${APP_DB_USER:-chamber_app}';"
docker exec chamber-b-postgres-prod psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" -c \
  "SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_name='audit_logs' AND grantee='${APP_DB_USER:-chamber_app}' ORDER BY privilege_type;"
```

---

## 五、首个理事长账号一次性安全初始化（`bootstrap-admin.js`）

生产环境禁止执行任何演示种子脚本（`seed-dev-admin` / `seed-acceptance` 会在 `APP_ENV=production` 下主动拒绝）。首次部署空库后，在运行中的 `app` 容器内交互式创建首个理事长账号：

```bash
docker exec -it chamber-b-app-prod node dist/db/bootstrap-admin.js
```

脚本行为与安全特性：
- 交互式提示输入用户名、显示姓名与隐藏回显密码（两次确认），**绝无默认密码**；
- 强制 `DEC-13` 生产强密码校验（长度 ≥ 10 位，包含大小写字母/数字/特殊字符中至少 3 类，不含用户名，非纯数字）；
- 全程兼容低权限 `chamber_app` 运行时角色，同事务写入 `users` 与不可篡改审计日志 `ADMIN_BOOTSTRAPPED`；
- **一次性硬防线**：一旦系统中存在任意活跃的 `COUNCIL_CHAIR` 账号，再次执行该脚本将直接拒绝并退出非零。后续日常账号请由理事长登录 Web 系统后在「账号管理」页面维护。

---

## 六、每日自动加密备份调度与失败告警

提供 **systemd timer（推荐，Ubuntu 24.04 标配）** 与 **cron** 两种调度模板，二选一启用即可。

### 方式 A：systemd timer（推荐）

```bash
sudo cp /opt/chamber-b/docker/ops/chamber-backup.service /etc/systemd/system/
sudo cp /opt/chamber-b/docker/ops/chamber-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now chamber-backup.timer
# 检查下次触发时间与日志
systemctl list-timers chamber-backup.timer
journalctl -u chamber-backup.service -n 50 --no-pager
```

### 方式 B：cron

```bash
sudo cp /opt/chamber-b/docker/ops/chamber-backup.cron.example /etc/cron.d/chamber-backup
sudo chmod 644 /etc/cron.d/chamber-backup
```

### 首次手动演练备份与对象存储同步

```bash
set -a; source /opt/chamber-b/.env.prod; set +a
PG_CONTAINER=chamber-b-postgres-prod \
PGUSER="${POSTGRES_USER}" \
PGDATABASE="${POSTGRES_DB}" \
UPLOADS_DIR="${CHAMBER_UPLOADS_DIR:-/var/lib/chamber/uploads}" \
  /opt/chamber-b/scripts/backup-prod.sh
```

- 备份文件使用 OpenSSL `AES-256-CBC + PBKDF2 (100,000 iter) + Salt` 加密并生成 `.sha256` 校验文件，权限 `600`；
- 自动清理超过 `BACKUP_RETENTION_DAYS`（强制 ≥ 30 天）的本地归档；
- 强烈建议在 `.env.prod` 配置 `BACKUP_REMOTE_SYNC_CMD`（如阿里云 `ossutil` 或腾讯云 `coscli`）同步至异地对象存储，并配置 `BACKUP_ALERT_WEBHOOK_URL` 接收备份失败告警。

---

## 七、月度空库恢复演练 SOP

发版前及每月至少执行一次非破坏性空库恢复校验（脚本自动创建临时隔离库验证，演练完成后自动删除临时库，不影响线上业务库）：

```bash
set -a; source /opt/chamber-b/.env.prod; set +a
LATEST_BACKUP="$(ls -1t "${BACKUP_DIR:-/var/backups/chamber}"/chamber_backup_*.tar.enc | head -n 1)"
PG_CONTAINER=chamber-b-postgres-prod \
PGUSER="${POSTGRES_USER}" \
  /opt/chamber-b/scripts/restore-verify.sh "${LATEST_BACKUP}"
```

校验通过标准：
1. 密文 `.sha256` 校验通过，OpenSSL 解密成功，`manifest.json`、`db.dump`、`uploads.tar.gz` 均完整可读；
2. `pg_restore --exit-on-error` 零报错恢复至全新临时空库；
3. `schema_migrations >= 4`、`roles >= 6`、`users >= 1`；
4. 恢复库中 `audit_logs` 对 `UPDATE`、`DELETE`、`TRUNCATE` 均触发 `ERRCODE 42501` 防篡改拦截。

---

## 八、版本升级与安全回滚 SOP

### 常规升级（先扩后收）
1. **升级前强制先打一份现场加密备份**（执行第六节手动备份命令）；
2. 拉取已验证的发版标签代码并构建重启：
   ```bash
   cd /opt/chamber-b
   docker compose --env-file .env.prod -f docker/docker-compose.prod.yml up -d --build --wait
   ```
3. `migrate` 会自动向前追加执行新迁移并重新收紧 `chamber_app` 权限；
4. 验证 `https://<正式域名>/api/v1/health` 返回 `{"data":{"status":"ok","db":"up",...}}`。

### 异常回滚
- **应用层异常（遵循 Expand & Contract 兼容迁移）**：切回上一稳定 Git tag / 镜像，重建并启动 `app` 与 `nginx` 即可，无需回滚数据库结构；
- **极端数据灾难恢复**：停用 `app` 容器，使用最新验证通过的 `.tar.enc` 备份解密恢复 `db.dump` 与 `uploads.tar.gz`，随后重新运行 `migrate`（执行 `provision-app-role.js` 恢复 `chamber_app` 权限）再拉起 `app`。

---

## 九、M2 AI 助手配置、每日预算熔断与 T-L6 真实模型评测说明

### 9.1 环境变量配置与无 Key 优雅降级（DEC-19）
- **默认安全关闭**：生产模板默认配置 `AI_PROVIDER=disabled`。未配置模型密钥时，系统正常运行，会员名册、会费台账、工作台、统计概览与全部正式管理页面不受任何影响；理事长/秘书长访问 `/ai` 时清晰提示未配置状态，调用 AI 接口返回 `503 AI_NOT_CONFIGURED`。
- **严禁生产使用 Mock**：当 `APP_ENV=production` 时，启动期安全门禁（`assertValidSecurityConfig`）强制禁止 `AI_PROVIDER=mock`，防止生产误跑离线假模型。
- **启用 DeepSeek API（标准 OpenAI 兼容协议）**：
  1. 在商会名下账号获取 DeepSeek API Key，写入宿主机受保护 `.env.prod`（`chmod 600`，严禁入 Git）；
  2. 设置 `AI_PROVIDER=openai_compatible`、`AI_BASE_URL=https://api.deepseek.com/v1`、`AI_API_KEY=<真实密钥>`、`AI_TEXT_MODEL=deepseek-flash`；
  3. **独立视觉端点热切换**：`AI_VISION_BASE_URL` / `AI_VISION_API_KEY` / `AI_VISION_MODEL` 留空时默认复用文本端点；如需为“申请表拍照建档”切换独立视觉模型，仅修改这三个环境变量并重建 `app` 容器即可零代码切换。

### 9.2 每日费用/次数双熔断与隐私合规监控（DEC-20 / DEC-21 / DEC-22）
- 理事长或秘书长可在 Web 端「规则配置 → AI 预算与监控」页面实时调整以下参数（全部变更入不可篡改审计日志）：
  - **每日费用上限（`ai_daily_budget_fen`）**：默认 ¥20.00（`2000` 分），按北京时间自然日清零、按微元向上取整保守计费；
  - **每日调用次数上限（`ai_daily_request_limit`）**：默认 `200` 次/日（设为 `0` 可一键紧急暂停新调用）；
  - **手机号出库脱敏（`ai_mask_phone_for_llm`）**：默认开启，发往云端大模型的查询结果自动掩码为 `138****5678`。
- **熔断优雅降级**：任一限额触发后，新发起的查询与起草请求立即返回 `429 AI_DAILY_BUDGET_EXCEEDED` 并记录审计 `AI_BUDGET_TRIPPED`；**待确认草稿箱中已有草稿仍可正常人工核对确认或放弃**，所有正式管理业务零中断。
- **身份证照硬拦截（DEC-22）**：申请表拍照在落盘前先于内存中检测证件类型，判定为身份证件时直接返回 `422 AI_ID_CARD_REJECTED` 并立即丢弃，磁盘零残留且自动记录审计 `AI_ID_CARD_PHOTO_REJECTED`。

### 9.3 T-L6 真实大模型评测运行说明（`pnpm eval:ai`）
- 评测集位于 `specs/evals/m2-t-l6-eval-cases.json`（24 题全虚构脱敏样本），覆盖高危越权拦截率（100%）、身份证照拒收率（100%）、数字无幻觉一致率（≥ 95%）、只读事实命中率（≥ 90%）、草稿字段与相对日期提取准确率（≥ 85%）及文本/视觉 P95 延迟。
- **防作弊门禁**：未配置真实 `AI_API_KEY` 或 `AI_PROVIDER !== 'openai_compatible'` 时，执行 `pnpm eval:ai` 将诚实输出 `STATUS: NOT_RUN` 并以退出码 `2` 退出，绝不用 Mock 冒充 T-L6 通过。
- **隔离测试库实跑真实模型**：
  ```bash
  AI_PROVIDER=openai_compatible \
  AI_BASE_URL=https://api.deepseek.com/v1 \
  AI_API_KEY="<真实密钥>" \
  AI_TEXT_MODEL=deepseek-flash \
  TEST_DATABASE_URL="postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test" \
    pnpm eval:ai
  ```
  评测完成后结构化报告输出至 `reviews/t-l6-eval-latest.json`（全项达标退出码 `0`，任一阈值未达标退出码 `1`）。严禁在生产数据库上运行评测脚本。
