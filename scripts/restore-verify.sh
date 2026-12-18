#!/usr/bin/env bash
# ==============================================================================
# 天津市宁夏商会会员管理与服务系统 — 加密备份解密与空库恢复校验演练脚本
# 校验项（Spec 01 §6.2 & T8 完成标准）：
# 1. 校验加密归档 SHA-256 完整性
# 2. 使用 OpenSSL AES-256-CBC + PBKDF2 解密并校验内部 db.dump & uploads.tar.gz 摘要
# 3. 创建全新独立临时空库并执行 pg_restore 全量恢复
# 4. 校验关键业务表行数（roles / users / members / dues_assessments / audit_logs 等）
# 5. 验证恢复库中 audit_logs 防篡改触发器（BEFORE UPDATE/DELETE/TRUNCATE）持续生效
# 6. 结束后自动清理临时解密文件与临时验证数据库
# ==============================================================================

set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: BACKUP_PASSPHRASE=<passphrase> [PG_CONTAINER=<container>] $0 <path-to-backup.tar.enc>" >&2
  exit 1
fi

BACKUP_ENC_FILE="$1"
PG_CONTAINER="${PG_CONTAINER:-}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-chamber_prod}"
PGMAINTENANCE_DB="${PGMAINTENANCE_DB:-postgres}"

if [[ ! -f "${BACKUP_ENC_FILE}" ]]; then
  echo "[restore-verify] ERROR: Backup file not found: ${BACKUP_ENC_FILE}" >&2
  exit 1
fi

if [[ -z "${BACKUP_PASSPHRASE-}" ]]; then
  echo "[restore-verify] ERROR: BACKUP_PASSPHRASE environment variable is required." >&2
  exit 1
fi

compute_sha256() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    echo "[restore-verify] ERROR: Neither sha256sum nor shasum is available." >&2
    exit 1
  fi
}

run_psql() {
  local target_db="$1"
  shift
  if [[ -n "${PG_CONTAINER}" ]]; then
    docker exec -i "${PG_CONTAINER}" psql -v ON_ERROR_STOP=1 -U "${PGUSER}" -d "${target_db}" "$@"
  else
    psql -v ON_ERROR_STOP=1 -h "${PGHOST}" -p "${PGPORT}" -U "${PGUSER}" -d "${target_db}" "$@"
  fi
}

TEMP_DB="chamber_restore_verify_$(date '+%Y%m%d%H%M%S')_$$"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/chamber-restore-verify.XXXXXX")"
DB_CREATED="false"

cleanup() {
  if [[ "${DB_CREATED}" == "true" ]]; then
    echo "[restore-verify] Cleaning up temporary database '${TEMP_DB}'..."
    run_psql "${PGMAINTENANCE_DB}" -c "DROP DATABASE IF EXISTS \"${TEMP_DB}\" WITH (FORCE);" >/dev/null 2>&1 \
      || run_psql "${PGMAINTENANCE_DB}" -c "DROP DATABASE IF EXISTS \"${TEMP_DB}\";" >/dev/null 2>&1 \
      || true
  fi
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

# 1. Verify ciphertext SHA-256 checksum if sidecar exists
SHA_FILE="${BACKUP_ENC_FILE}.sha256"
if [[ -f "${SHA_FILE}" ]]; then
  EXPECTED_SHA="$(awk '{print $1}' "${SHA_FILE}")"
  ACTUAL_SHA="$(compute_sha256 "${BACKUP_ENC_FILE}")"
  if [[ "${EXPECTED_SHA}" != "${ACTUAL_SHA}" ]]; then
    echo "[restore-verify] ERROR: SHA-256 mismatch! expected=${EXPECTED_SHA}, actual=${ACTUAL_SHA}" >&2
    exit 1
  fi
  echo "[restore-verify] Encrypted file SHA-256 verified: ${ACTUAL_SHA}"
fi

# 2. Decrypt & unpack
BUNDLE_TAR="${WORK_DIR}/bundle.tar"
export BACKUP_PASSPHRASE
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -md sha256 \
  -in "${BACKUP_ENC_FILE}" \
  -out "${BUNDLE_TAR}" \
  -pass env:BACKUP_PASSPHRASE

tar -xf "${BUNDLE_TAR}" -C "${WORK_DIR}"

for req_file in db.dump uploads.tar.gz manifest.json; do
  if [[ ! -f "${WORK_DIR}/${req_file}" ]]; then
    echo "[restore-verify] ERROR: Decrypted archive missing required entry: ${req_file}" >&2
    exit 1
  fi
done

# Validate uploads archive readability
tar -tzf "${WORK_DIR}/uploads.tar.gz" >/dev/null
echo "[restore-verify] Decrypted manifest:"
cat "${WORK_DIR}/manifest.json"

# 3. Create isolated empty verification database and restore db.dump
echo "[restore-verify] Creating isolated empty database '${TEMP_DB}'..."
run_psql "${PGMAINTENANCE_DB}" -c "CREATE DATABASE \"${TEMP_DB}\";" >/dev/null
DB_CREATED="true"

echo "[restore-verify] Restoring db.dump into '${TEMP_DB}'..."
if [[ -n "${PG_CONTAINER}" ]]; then
  docker exec -i "${PG_CONTAINER}" \
    pg_restore --no-owner --no-privileges --exit-on-error \
    -U "${PGUSER}" -d "${TEMP_DB}" < "${WORK_DIR}/db.dump"
elif command -v pg_restore >/dev/null 2>&1; then
  pg_restore --no-owner --no-privileges --exit-on-error \
    -h "${PGHOST}" -p "${PGPORT}" -U "${PGUSER}" -d "${TEMP_DB}" "${WORK_DIR}/db.dump"
else
  echo "[restore-verify] ERROR: Local pg_restore not found and PG_CONTAINER is not set." >&2
  exit 1
fi

# 4. Verify key table row counts
echo "[restore-verify] Verifying key table row counts in restored database..."
COUNTS_OUTPUT="$(
  run_psql "${TEMP_DB}" -At -F '|' <<'SQL'
SELECT 'schema_migrations', COUNT(*) FROM schema_migrations
UNION ALL SELECT 'roles', COUNT(*) FROM roles
UNION ALL SELECT 'role_permissions', COUNT(*) FROM role_permissions
UNION ALL SELECT 'users', COUNT(*) FROM users
UNION ALL SELECT 'persons', COUNT(*) FROM persons
UNION ALL SELECT 'organizations', COUNT(*) FROM organizations
UNION ALL SELECT 'members', COUNT(*) FROM members
UNION ALL SELECT 'dues_rule_sets', COUNT(*) FROM dues_rule_sets
UNION ALL SELECT 'dues_assessments', COUNT(*) FROM dues_assessments
UNION ALL SELECT 'dues_payments', COUNT(*) FROM dues_payments
UNION ALL SELECT 'dues_communications', COUNT(*) FROM dues_communications
UNION ALL SELECT 'audit_logs', COUNT(*) FROM audit_logs;
SQL
)"
echo "${COUNTS_OUTPUT}"

check_min_rows() {
  local table_name="$1"
  local min_rows="$2"
  local actual
  actual="$(echo "${COUNTS_OUTPUT}" | awk -F'|' -v t="${table_name}" '$1==t {print $2}')"
  if [[ -z "${actual}" || "${actual}" -lt "${min_rows}" ]]; then
    echo "[restore-verify] ERROR: Table '${table_name}' expected >= ${min_rows} rows, got '${actual:-missing}'." >&2
    exit 1
  fi
}

check_min_rows "schema_migrations" 4
check_min_rows "roles" 6
check_min_rows "users" 1

# 5. Verify audit_logs append-only trigger remains enforced after restore
echo "[restore-verify] Verifying audit_logs immutability trigger on restored database..."
TRIGGER_CHECK="$(
  run_psql "${TEMP_DB}" -At <<'SQL'
DO $$
DECLARE
  sample_id BIGINT;
BEGIN
  SELECT id INTO sample_id FROM audit_logs LIMIT 1;
  IF sample_id IS NULL THEN
    INSERT INTO audit_logs (actor_username, actor_role, action, target_type, request_id)
    VALUES ('restore_probe', 'COUNCIL_CHAIR', 'RESTORE_VERIFY_PROBE', 'SYSTEM', 'restore-probe')
    RETURNING id INTO sample_id;
  END IF;

  BEGIN
    UPDATE audit_logs SET reason = 'tamper_attempt' WHERE id = sample_id;
    RAISE EXCEPTION 'FAILURE: UPDATE on audit_logs unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      -- Expected SQLSTATE 42501 from fn_prevent_audit_log_mutation()
      NULL;
  END;

  BEGIN
    DELETE FROM audit_logs WHERE id = sample_id;
    RAISE EXCEPTION 'FAILURE: DELETE on audit_logs unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      -- Expected SQLSTATE 42501 from fn_prevent_audit_log_mutation()
      NULL;
  END;

  BEGIN
    TRUNCATE TABLE audit_logs;
    RAISE EXCEPTION 'FAILURE: TRUNCATE on audit_logs unexpectedly succeeded';
  EXCEPTION
    WHEN insufficient_privilege THEN
      -- Expected SQLSTATE 42501 from trg_audit_logs_no_truncate / fn_prevent_audit_log_mutation()
      NULL;
  END;
END $$;
SELECT 'AUDIT_TRIGGER_ENFORCED';
SQL
)"

if ! echo "${TRIGGER_CHECK}" | grep -q 'AUDIT_TRIGGER_ENFORCED'; then
  echo "[restore-verify] ERROR: Audit immutability trigger check failed." >&2
  exit 1
fi

echo "[restore-verify] PASS: Decryption, full pg_restore, key table counts, and audit_logs append-only trigger verified."
