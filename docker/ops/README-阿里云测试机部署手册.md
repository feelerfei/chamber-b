# 阿里云测试机部署与日常更新手册（2 核 2G 经济型 e · 公网 IP 模式）

> **适用场景**：在个人或团队测试用阿里云 ECS（Ubuntu 24.04 LTS）上快速部署本系统（M1 会员与会费闭环 + M2 AI 助手），通过 `http://<测试机公网IP>:13100` 直接访问验收与演示（无需先买域名和 ICP 备案）。  
> **正式生产上线**：商会正式启用、绑定已备案域名与 HTTPS 时，请按 [README-生产部署与运维手册.md](README-生产部署与运维手册.md) 切至 `docker/docker-compose.prod.yml`。  
> **数据安全红线**：测试机**仅允许使用全虚构或彻底脱敏数据**，严禁上传商会真实会员名单、真实手机号、身份证件或真实签批申请表照片；严禁将任何密码或 API Key 写入 Git 仓库或聊天记录。

---

## 一、实测云主机选型与前置准备

### 1.1 推荐云资源（实测验证稳定）
- **ECS 规格**：阿里云 ECS 经济型 e 实例（`ecs.e-c1m1.large`，2 核 2G、3M 固定带宽、40G ESSD Entry 系统盘，地域 **华北 2 北京**，镜像 **Ubuntu 24.04 64 位**）。
  - *保价提醒*：99 计划优惠机切勿中途升降配或改带宽，否则会失去续费同价权益。
- **可选 OSS**：阿里云 OSS **标准 - 本地冗余存储包（40GB，中国内地通用）**，建 Bucket 时选择 **华北 2（北京）· 标准存储 · 本地冗余（LRS）· 私有读写**，用于演练每日加密备份内网免流量同步。

### 1.2 阿里云控制台与本机免密 SSH 配置
1. **重置 root 密码**：在 ECS 控制台实例右侧点击「更多 → 密码/密钥 → 重置实例密码」，重启生效并记下公网 IP（下文用 `<ECS_IP>` 代替）。
2. **安全组入方向规则（最小放行）**：
   - 放行 `TCP 22`（SSH 远程登录）；
   - 放行 `TCP 13100/13100`（测试 Web 入口，仅内部测试时建议将访问来源限制为自己的出口 IP）；
   - **严禁放行 `5432`、`54332`、`13001`**（数据库与后端内部端口绝不暴露公网）。
3. **本机 Mac 配置免密 SSH 公钥**（后续同步与运维均免输密码）：
   ```bash
   export ECS_IP="<测试机公网IP>"
   [ -f ~/.ssh/id_ed25519.pub ] || ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
   ssh-copy-id -i ~/.ssh/id_ed25519.pub root@${ECS_IP}
   ```

---

## 二、服务器一次性初始化（仅新机首次执行）

登录服务器 `ssh root@${ECS_IP}` 执行以下脚本，一次性完成 **北京时区、4GB Swap 防构建 OOM、阿里云源安装 Docker CE & Compose、国内多源镜像加速 + 日志轮转、创建持久化目录**：

```bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# 1. 设置北京时间（保障会费逾期、AI 每日预算熔断与定时备份自然日一致）
timedatectl set-timezone Asia/Shanghai

# 2. 创建 4GB Swap（2G 物理内存本机执行 Vite/TS Docker 构建的关键保护）
if [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
sysctl -w vm.swappiness=20 >/dev/null
echo 'vm.swappiness=20' > /etc/sysctl.d/99-swap.conf

# 3. 通过阿里云国内源安装 Docker CE 与 Docker Compose 插件
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git rsync openssl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://mirrors.aliyun.com/docker-ce/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://mirrors.aliyun.com/docker-ce/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker

# 4. 配置国内可用 Docker 镜像加速源 + 容器日志轮转（防日志写满 40G 系统盘）
#    如已领取阿里云个人 ACR 加速地址，可追加至 registry-mirrors 列表末尾
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'EOF'
{
  "registry-mirrors": [
    "https://docker.m.daocloud.io",
    "https://docker.1ms.run",
    "https://docker.1panel.live"
  ],
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "20m",
    "max-file": "3"
  }
}
EOF
systemctl daemon-reload
systemctl restart docker

# 5. 创建代码、持久化与加密备份目录
mkdir -p /opt/chamber-b /var/lib/chamber/pgdata /var/lib/chamber/uploads /var/backups/chamber
chmod 700 /var/lib/chamber/pgdata /var/lib/chamber/uploads /var/backups/chamber

# 6. 核验
free -h && docker --version && docker compose version
```

> **实测经验**：部分阿里云账号默认专属加速域名未收录 `postgres:16-alpine` 等官方镜像，配置多个国内镜像源（DaoCloud / 1ms / 1Panel）可确保 `postgres:16-alpine`、`node:22-alpine`、`nginx:1.26-alpine` 稳定拉取。

---

## 三、首次部署与公网测试安全配置

### 3.1 从本机增量同步代码至服务器
在本机仓库根目录执行（跳过本地依赖、构建产物与本地环境文件）：

```bash
export ECS_IP="<测试机公网IP>"
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude coverage --exclude uploads \
  --exclude dist --exclude playwright-report --exclude test-results \
  --exclude .env --exclude .env.prod --exclude .env.acceptance \
  --exclude set-deepseek-key.sh \
  --exclude docker/docker-compose.ecs-test.override.yml \
  ./ root@${ECS_IP}:/opt/chamber-b/
```

### 3.2 在服务器生成强口令环境文件与安全覆写配置
登录服务器 `ssh root@${ECS_IP}` 执行：

```bash
set -euo pipefail
ECS_IP="<测试机公网IP>"
cd /opt/chamber-b

# 1. 服务器本机随机生成高强度数据库口令（chmod 600，绝不入 Git）
if [ ! -f /opt/chamber-b/.env.acceptance ]; then
  PG_PW="$(openssl rand -hex 24)"
  APP_PW="$(openssl rand -hex 24)"
  cat > /opt/chamber-b/.env.acceptance <<EOF
POSTGRES_ACCEPTANCE_DB=chamber_acceptance
POSTGRES_ACCEPTANCE_USER=chamber_acceptance
POSTGRES_ACCEPTANCE_PASSWORD=${PG_PW}
APP_ACCEPTANCE_DB_USER=chamber_app
APP_ACCEPTANCE_DB_PASSWORD=${APP_PW}
ACCEPTANCE_PORT=13100
ACCEPTANCE_ALLOWED_ORIGINS=http://${ECS_IP}:13100
ACCEPTANCE_AI_PROVIDER=mock
EOF
  chmod 600 /opt/chamber-b/.env.acceptance
fi

# 2. 生成服务器独有 Compose 覆写配置：
#    - 将 PostgreSQL 端口严格绑定在 127.0.0.1（永不监听公网 0.0.0.0）
#    - 针对 2C2G 主机微调 PostgreSQL 内存参数
#    - 公网测试环境强制开启图形验证码防爆破
cat > /opt/chamber-b/docker/docker-compose.ecs-test.override.yml <<'EOF'
services:
  postgres-acceptance:
    command: ["postgres", "-c", "shared_buffers=256MB", "-c", "work_mem=4MB", "-c", "max_connections=50"]
    ports: !override
      - "127.0.0.1:54332:5432"

  app-acceptance:
    environment:
      AUTH_CAPTCHA_MODE: always
EOF

# 3. 构建并启动全部容器（自动运行 0001~0004 迁移与最小权限角色 chamber_app 置备）
docker compose \
  --env-file /opt/chamber-b/.env.acceptance \
  -f /opt/chamber-b/docker/docker-compose.acceptance.yml \
  -f /opt/chamber-b/docker/docker-compose.ecs-test.override.yml \
  up -d --build --wait
```

### 3.3 首次灌入全虚构演示数据并核验
仅在首次空库部署后执行一次：

```bash
ssh root@${ECS_IP} "docker exec chamber-b-app-acceptance node dist/db/seed-acceptance.js"
```

外网核验（本机终端执行）：

```bash
curl -fsS http://${ECS_IP}:13100/api/v1/health
curl -fsSI http://${ECS_IP}:13100/ | head -n 10
```

- 预期健康接口返回 `{"data":{"status":"ok","db":"up",...}}`；
- 6 个全虚构演示账号（`chair_demo`、`secretary_demo`、`finance_demo`、`president_demo`、`exec_vp_demo`、`vp_demo`）及默认测试密码定义于 `apps/api/src/db/seed-dev-admin.ts`。**上线公网测试机后建议立即登录修改测试密码或收窄安全组来源 IP**。

---

## 四、接入真实 DeepSeek API Key（静默安全配置）

测试机默认使用 `ACCEPTANCE_AI_PROVIDER=mock`（离线零费用）。如需在测试机启用真实 DeepSeek（默认模型 `deepseek-flash`，原生支持文本与拍照视觉提取，每日熔断上限 ¥20 / 200 次），在服务器放置无密钥静默脚本 `/opt/chamber-b/set-deepseek-key.sh`（`chmod 700`）：

```bash
cat > /opt/chamber-b/set-deepseek-key.sh <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="/opt/chamber-b/.env.acceptance"
read -rsp "请输入 DeepSeek API Key（输入时不显示，回车确认）: " KEY
echo ""
KEY="$(printf '%s' "$KEY" | tr -d '\r\n ')"
[ -n "$KEY" ] || { echo "已取消：Key 不能为空。" >&2; exit 1; }

TMP_FILE="$(mktemp "${ENV_FILE}.XXXXXX")"
chmod 600 "$TMP_FILE"
trap 'rm -f "$TMP_FILE"' EXIT

grep -v -E '^(ACCEPTANCE_AI_PROVIDER|AI_API_KEY)=' "$ENV_FILE" > "$TMP_FILE" || true
printf 'ACCEPTANCE_AI_PROVIDER=openai_compatible\n' >> "$TMP_FILE"
printf 'AI_API_KEY=%s\n' "$KEY" >> "$TMP_FILE"
mv "$TMP_FILE" "$ENV_FILE"
chmod 600 "$ENV_FILE"
unset KEY

docker compose \
  --env-file "$ENV_FILE" \
  -f /opt/chamber-b/docker/docker-compose.acceptance.yml \
  -f /opt/chamber-b/docker/docker-compose.ecs-test.override.yml \
  up -d --no-deps --force-recreate --wait app-acceptance

# 必须同步重启 Nginx 以刷新 app-acceptance 容器内网 IP，避免出现 502 Bad Gateway
docker restart chamber-b-nginx-acceptance >/dev/null
sleep 2

docker inspect chamber-b-app-acceptance --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep -E '^AI_(PROVIDER|BASE_URL|TEXT_MODEL)='
curl -fsS http://127.0.0.1:13100/api/v1/health && echo ""
EOF
chmod 700 /opt/chamber-b/set-deepseek-key.sh
```

随后在本机交互式运行并粘贴密钥（不回显、不留历史、不入对话）：

```bash
ssh -t root@${ECS_IP} /opt/chamber-b/set-deepseek-key.sh
```

---

## 五、日常迭代更新 SOP（2 条命令完成发布）

本地代码提交并通过测试后，在本机仓库根目录依次执行以下 2 条命令即可平滑更新测试机（**保留数据库、上传附件、`.env.acceptance` 与 DeepSeek 配置**，命中 Docker 依赖层缓存时全程约 1–1.5 分钟）：

```bash
export ECS_IP="<测试机公网IP>"

# 1. 安全增量同步（显式排除服务器独有配置，避免被 --delete 误删）
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude coverage --exclude uploads \
  --exclude dist --exclude playwright-report --exclude test-results \
  --exclude .env --exclude .env.prod --exclude .env.acceptance \
  --exclude set-deepseek-key.sh \
  --exclude docker/docker-compose.ecs-test.override.yml \
  ./ root@${ECS_IP}:/opt/chamber-b/

# 2. 重新构建并重启容器（自动执行新增向前迁移，并重启 Nginx 刷新上游解析）
ssh root@${ECS_IP} "cd /opt/chamber-b && docker compose --env-file .env.acceptance -f docker/docker-compose.acceptance.yml -f docker/docker-compose.ecs-test.override.yml up -d --build --wait && docker restart chamber-b-nginx-acceptance"

# 3. 外网快速核验
curl -fsS http://${ECS_IP}:13100/api/v1/health && echo ""
```

---

## 六、2 核 2G 实测基线与常用运维命令

- **实测资源占用**（M1 + M2 全量上线后）：
  - 3 个运行容器总内存约 **138 MiB**（Nginx `~12 MiB`、Fastify API `~39 MiB`、PostgreSQL 16 `~87 MiB`），整机已用内存约 `650 MiB / 1.7 GiB`，空闲 > `1.0 GiB`；
  - 40G 系统盘已用约 `8.9 GB`（含 4G Swap 与 Docker 构建缓存），剩余 `29 GB`。
- **常用排障命令**（登录服务器后执行）：
  ```bash
  # 查看容器状态与实时日志
  docker ps
  docker logs -f --tail 100 chamber-b-app-acceptance

  # 查看磁盘与内存占用；磁盘偏紧时清理旧 Docker 构建缓存（不删运行中容器与数据卷）
  free -h && df -h /
  docker image prune -f && docker builder prune -f
  ```

---

## 七、后续切往商会正式生产机的关键清单

测试验收通过准备正式启用时，**不要直接把测试机当生产机用**，请按以下顺序独立部署：
1. 使用 **天津市宁夏商会**《社会团体法人登记证书》完成商会专属阿里云账号的企业/组织实名认证，新购独立生产 ECS（华北 2 北京）与 40GB OSS（华北 2 北京、本地冗余、私有）；
2. 在商会账号下注册 `.cn` 域名（持有人填「天津市宁夏商会」），通过阿里云提交天津管局 ICP 备案（约 1–3 周）并在上线 30 天内补做公安联网备案；
3. 配好 DNS `A` 记录与 `acme.sh` + Let's Encrypt 免费自动续期证书（输出至 `/etc/chamber/certs/fullchain.pem` 与 `privkey.pem`）；
4. 严格按 [README-生产部署与运维手册.md](README-生产部署与运维手册.md) 使用 `docker/docker-compose.prod.yml`、`.env.prod`、`bootstrap-admin.js` 与 `systemd timer` 每日加密备份 + OSS 同步上线。
