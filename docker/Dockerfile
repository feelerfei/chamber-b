# ==============================================================================
# 天津市宁夏商会会员管理与服务系统 — 多阶段容器构建（纯宽松商用基础镜像）
# 基础镜像许可：
# - node:22-alpine (MIT)
# - nginx:1.26-alpine (BSD-2-Clause)
# ==============================================================================

# ------------------------------------------------------------------------------
# Stage 1: 全量构建 packages/domain, packages/contracts, apps/api, apps/web
# ------------------------------------------------------------------------------
FROM node:22-alpine AS builder

WORKDIR /app
ENV TZ=Asia/Shanghai

RUN npm install -g pnpm@12.26.0

# 先拷贝清单与锁文件最大化利用层缓存（排除 e2e 避免拉取 Playwright）
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/domain/package.json packages/domain/tsconfig.json ./packages/domain/
COPY packages/contracts/package.json packages/contracts/tsconfig.json ./packages/contracts/
COPY apps/api/package.json apps/api/tsconfig.json apps/api/tsconfig.build.json ./apps/api/
COPY apps/web/package.json apps/web/tsconfig.json ./apps/web/

RUN pnpm install --frozen-lockfile --filter @chamber/api... --filter @chamber/web...

# 拷贝源码并编译
COPY packages/domain/src ./packages/domain/src
COPY packages/contracts/src ./packages/contracts/src
COPY apps/api/src ./apps/api/src
COPY apps/web ./apps/web
COPY migrations ./migrations

RUN pnpm --filter @chamber/domain build \
 && pnpm --filter @chamber/contracts build \
 && pnpm --filter @chamber/api build \
 && pnpm --filter @chamber/web build

# ------------------------------------------------------------------------------
# Stage 2: 仅安装 @chamber/api 生产运行时依赖（零 devDependencies 残留）
# ------------------------------------------------------------------------------
FROM node:22-alpine AS api-prod-deps

WORKDIR /app
ENV NODE_ENV=production

RUN npm install -g pnpm@12.26.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/domain/package.json ./packages/domain/
COPY packages/contracts/package.json ./packages/contracts/
COPY apps/api/package.json ./apps/api/

RUN pnpm install --prod --frozen-lockfile --filter @chamber/api... --ignore-scripts

# ------------------------------------------------------------------------------
# Stage 3: 后端生产/验收运行时镜像（node:22-alpine, 非 root 运行）
# ------------------------------------------------------------------------------
FROM node:22-alpine AS api

WORKDIR /app
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    API_HOST=0.0.0.0 \
    API_PORT=13001 \
    STORAGE_LOCAL_DIR=/var/lib/chamber/uploads

RUN mkdir -p /var/lib/chamber/uploads \
 && chown -R node:node /app /var/lib/chamber/uploads

# 仅拷贝纯生产依赖与编译后的 dist + migrations
COPY --from=api-prod-deps --chown=node:node /app/package.json ./
COPY --from=api-prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=api-prod-deps --chown=node:node /app/packages/domain/package.json ./packages/domain/
COPY --from=api-prod-deps --chown=node:node /app/packages/contracts/package.json ./packages/contracts/
COPY --from=api-prod-deps --chown=node:node /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=api-prod-deps --chown=node:node /app/apps/api/package.json ./apps/api/
COPY --from=api-prod-deps --chown=node:node /app/apps/api/node_modules ./apps/api/node_modules

COPY --from=builder --chown=node:node /app/packages/domain/dist ./packages/domain/dist
COPY --from=builder --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=node:node /app/migrations ./migrations

USER node
WORKDIR /app/apps/api

EXPOSE 13001

HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || '13001') + '/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# 启动时自动执行向前追加数据库迁移（含校验和防篡改），随后 exec 启动 API 服务
CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/server.js"]

# ------------------------------------------------------------------------------
# Stage 4: 前端静态资源与 Nginx 反向代理镜像（nginx:1.26-alpine, BSD-2-Clause）
# ------------------------------------------------------------------------------
FROM nginx:1.26-alpine AS web

ENV TZ=Asia/Shanghai

COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
COPY docker/nginx.acceptance.conf /etc/nginx/conf.d/default.conf

EXPOSE 80 443
