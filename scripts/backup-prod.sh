#!/usr/bin/env bash
# ==============================================================================
# 天津市宁夏商会会员管理与服务系统 — 生产/验收每日加密备份脚本
# 能力（Spec 01 §6.2 & 开发流程与验收规范 阶段 5）：
# 1. PostgreSQL pg_dump --format=custom 全量逻辑备份（支持宿主机或 Docker 容器执行）
# 2. 受保护附件目录归档（支持宿主机目录或应用容器内目录）
# 3. OpenSSL AES-256-CBC + PBKDF2 + Salt 加密（跨 macOS LibreSSL / OpenSSL 3+ & Linux 兼容）
# 4. 生成 SHA-256 完整性校验文件
# 5. 自动清理超期本地归档（保留天数强制 >= 30 天）
# 6. 可选失败告警钩子（配置 BACKUP_ALERT_WEBHOOK_URL 时，异常退出自动发送脱敏 JSON 告警）
# ==============================================================================

set -euo pipefail

TIMESTAMP="$(TZ=Asia/Shanghai date '+%Y%m%d_%H%M%S')"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
PG_CONTAINER="${PG_CONTAINER:-}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-chamber_prod}"
PGDATABASE="${PGDATABASE:-chamber_prod}"
UPLOADS_DIR="${UPLOADS_DIR:-}"
APP_CONTAINER="${APP_CONTAINER:-}"
APP_UPLOADS_PATH="${APP_UPLOADS_PATH:-/var/lib/chamber/uploads}"
BACKUP_ALERT_WEBHOOK_URL="${BACKUP_ALERT_WEBHOOK_URL-}"

WORK_DIR=""
BACKUP_SUCCEEDED="false"
LAST_FAILED_LINE="0"

json_escape() {
  local raw="${1-}"
  raw="${raw//\\/\\\\}"
  raw="${raw//\"/\\\"}"
  raw="${raw//$'\n'/ }"
  raw="${raw//$'\r'/ }"
  printf '%s' "${raw}"
}

send_failure_alert() {
  local exit_code="$1"
  if [[ -z "${BACKUP_ALERT_WEBHOOK_URL-}" ]]; then
    return 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    echo "[backup] WARN: BACKUP_ALERT_WEBHOOK_URL is set, but curl is not installed; skipping failure alert." >&2
    return 0
  fi

  local host_name
  host_name="$(hostname 2>/dev/null || echo 'unknown-host')"
  local alert_time
  alert_time="$(TZ=Asia/Shanghai date '+%Y-%m-%dT%H:%M:%S+08:00')"
  local payload
  payload="$(printf '{"event":"chamber_backup_failed","status":"error","database":"%s","host":"%s","timestamp":"%s","exitCode":%s,"failedLine":%s,"message":"Encrypted backup failed; inspect host backup logs."}' \
    "$(json_escape "${PGDATABASE}")" \
    "$(json_escape "${host_name}")" \
    "$(json_escape "${alert_time}")" \
    "${exit_code}" \
    "${LAST_FAILED_LINE}")"

  echo "[backup] Sending failure alert webhook notification..." >&2
  curl -fsS --max-time 10 -X POST \
    -H 'Content-Type: application/json' \
    --data "${payload}" \
    "${BACKUP_ALERT_WEBHOOK_URL}" >/dev/null 2>&1 || \
    echo "[backup] WARN: Failed to deliver backup failure alert webhook." >&2
}

on_err() {
  LAST_FAILED_LINE="$1"
}

cleanup() {
  local exit_code=$?
  if [[ -n "${WORK_DIR-}" && -d "${WORK_DIR}" ]]; then
    rm -rf "${WORK_DIR}"
  fi
  if [[ "${exit_code}" -ne 0 && "${BACKUP_SUCCEEDED}" != "true" ]]; then
    send_failure_alert "${exit_code}" || true
  fi
}

trap 'on_err "$LINENO"' ERR
trap cleanup EXIT

if [[ -z "${BACKUP_PASSPHRASE-}" ]]; then
  echo "[backup] ERROR: BACKUP_PASSPHRASE environment variable is required." >&2
  exit 1
fi

if [[ "${BACKUP_RETENTION_DAYS}" -lt 30 ]]; then
  echo "[backup] ERROR: BACKUP_RETENTION_DAYS must be >= 30 (got ${BACKUP_RETENTION_DAYS})." >&2
  exit 1
fi

compute_sha256() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    echo "[backup] ERROR: Neither sha256sum nor shasum is available." >&2
    exit 1
  fi
}

mkdir -p "${BACKUP_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/chamber-backup.XXXXXX")"

DB_DUMP_FILE="${WORK_DIR}/db.dump"
UPLOADS_ARCHIVE="${WORK_DIR}/uploads.tar.gz"
MANIFEST_FILE="${WORK_DIR}/manifest.json"
BUNDLE_TAR="${WORK_DIR}/bundle.tar"
FINAL_ENC_FILE="${BACKUP_DIR}/chamber_backup_${PGDATABASE}_${TIMESTAMP}.tar.enc"
FINAL_SHA_FILE="${FINAL_ENC_FILE}.sha256"

echo "[backup] Starting backup for database '${PGDATABASE}' at ${TIMESTAMP} (Asia/Shanghai)..."

# 1. PostgreSQL custom-format dump
if [[ -n "${PG_CONTAINER}" ]]; then
  echo "[backup] Dumping PostgreSQL via docker exec (${PG_CONTAINER})..."
  docker exec -i "${PG_CONTAINER}" \
    pg_dump --format=custom --no-owner --no-privileges \
    -U "${PGUSER}" -d "${PGDATABASE}" > "${DB_DUMP_FILE}"
elif command -v pg_dump >/dev/null 2>&1; then
  echo "[backup] Dumping PostgreSQL via local pg_dump (${PGHOST}:${PGPORT})..."
  pg_dump --format=custom --no-owner --no-privileges \
    -h "${PGHOST}" -p "${PGPORT}" -U "${PGUSER}" -d "${PGDATABASE}" \
    -f "${DB_DUMP_FILE}"
else
  echo "[backup] ERROR: Local pg_dump not found and PG_CONTAINER is not set." >&2
  exit 1
fi

if [[ ! -s "${DB_DUMP_FILE}" ]]; then
  echo "[backup] ERROR: Generated PostgreSQL dump is empty." >&2
  exit 1
fi

# 2. Archive protected attachments directory
if [[ -n "${UPLOADS_DIR}" && -d "${UPLOADS_DIR}" ]]; then
  echo "[backup] Archiving host uploads directory: ${UPLOADS_DIR}"
  tar -czf "${UPLOADS_ARCHIVE}" -C "${UPLOADS_DIR}" .
elif [[ -n "${APP_CONTAINER}" ]]; then
  echo "[backup] Archiving uploads directory from container ${APP_CONTAINER}:${APP_UPLOADS_PATH}"
  docker exec "${APP_CONTAINER}" sh -c "mkdir -p '${APP_UPLOADS_PATH}' && tar -czf - -C '${APP_UPLOADS_PATH}' ." > "${UPLOADS_ARCHIVE}"
else
  echo "[backup] No uploads directory specified; creating empty uploads archive."
  mkdir -p "${WORK_DIR}/empty_uploads"
  tar -czf "${UPLOADS_ARCHIVE}" -C "${WORK_DIR}/empty_uploads" .
fi

DB_DUMP_SHA="$(compute_sha256 "${DB_DUMP_FILE}")"
UPLOADS_SHA="$(compute_sha256 "${UPLOADS_ARCHIVE}")"
DB_DUMP_BYTES="$(wc -c < "${DB_DUMP_FILE}" | tr -d ' ')"
UPLOADS_BYTES="$(wc -c < "${UPLOADS_ARCHIVE}" | tr -d ' ')"

cat > "${MANIFEST_FILE}" <<EOF
{
  "createdAt": "$(TZ=Asia/Shanghai date '+%Y-%m-%dT%H:%M:%S+08:00')",
  "database": "${PGDATABASE}",
  "cipher": "aes-256-cbc-pbkdf2-sha256",
  "dbDumpBytes": ${DB_DUMP_BYTES},
  "dbDumpSha256": "${DB_DUMP_SHA}",
  "uploadsArchiveBytes": ${UPLOADS_BYTES},
  "uploadsArchiveSha256": "${UPLOADS_SHA}"
}
EOF

# 3. Combine & encrypt bundle via OpenSSL AES-256-CBC + PBKDF2 + Salt (passphrase via env)
tar -cf "${BUNDLE_TAR}" -C "${WORK_DIR}" db.dump uploads.tar.gz manifest.json

export BACKUP_PASSPHRASE
openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -md sha256 \
  -in "${BUNDLE_TAR}" \
  -out "${FINAL_ENC_FILE}" \
  -pass env:BACKUP_PASSPHRASE

chmod 600 "${FINAL_ENC_FILE}"

# 4. Write SHA-256 checksum file alongside encrypted archive
ENC_SHA="$(compute_sha256 "${FINAL_ENC_FILE}")"
printf '%s  %s\n' "${ENC_SHA}" "$(basename "${FINAL_ENC_FILE}")" > "${FINAL_SHA_FILE}"
chmod 600 "${FINAL_SHA_FILE}"

# 5. Enforce retention cleanup (>= 30 days)
DELETED_COUNT="$(find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name 'chamber_backup_*.tar.enc' -o -name 'chamber_backup_*.tar.enc.sha256' \) -mtime +"${BACKUP_RETENTION_DAYS}" -print -delete | wc -l | tr -d ' ')"

# 6. Optional remote object-storage sync (OSS / COS)
if [[ -n "${BACKUP_REMOTE_SYNC_CMD:-}" ]]; then
  echo "[backup] Running configured remote sync command..."
  bash -c "${BACKUP_REMOTE_SYNC_CMD}"
fi

BACKUP_SUCCEEDED="true"
echo "[backup] SUCCESS: Encrypted archive written to ${FINAL_ENC_FILE}"
echo "[backup] SHA-256: ${ENC_SHA} (saved to ${FINAL_SHA_FILE})"
echo "[backup] Retention policy: >= ${BACKUP_RETENTION_DAYS} days (expired files pruned: ${DELETED_COUNT})"
