-- ==============================================================================
-- Migration: 0001_init_schema.sql
-- Description: 初始化天津市宁夏商会会员管理与服务系统全部核心表、物理约束、索引与审计防篡改触发器
-- Spec: specs/03-数据模型与并发迁移设计.md (27 个编号项共 29 张业务表)
-- Dec anchors: DEC-09 (archive_no 部分唯一索引), DEC-11 (persons 个人信息最小化)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. 认证、角色与安全表 (7 张表)
-- ------------------------------------------------------------------------------

CREATE TABLE roles (
  code VARCHAR(64) PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  default_route VARCHAR(128) NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE role_permissions (
  role_code VARCHAR(64) NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission_code VARCHAR(64) NOT NULL,
  PRIMARY KEY (role_code, permission_code)
);

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(64) NOT NULL UNIQUE
    CHECK (username = lower(btrim(username)) AND length(username) >= 3),
  display_name VARCHAR(64) NOT NULL CHECK (btrim(display_name) <> ''),
  password_hash TEXT NOT NULL,
  role_code VARCHAR(64) NOT NULL REFERENCES roles(code),
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'DISABLED')),
  user_scope VARCHAR(16) NOT NULL DEFAULT 'INTERNAL'
    CHECK (user_scope IN ('INTERNAL', 'ENTERPRISE')),
  bound_organization_id UUID NULL,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  token_hash CHAR(64) NOT NULL UNIQUE,
  csrf_secret CHAR(64) NOT NULL,
  ip_address VARCHAR(64) NULL,
  user_agent TEXT NULL,
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_reason VARCHAR(64) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_sessions_active_user
  ON user_sessions(user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE auth_login_locks (
  username_key VARCHAR(64) PRIMARY KEY,
  failed_count INT NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  first_failed_at TIMESTAMPTZ NULL,
  locked_until TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE auth_ip_rate_limits (
  id BIGSERIAL PRIMARY KEY,
  ip_address VARCHAR(64) NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_auth_ip_rate_ip_time
  ON auth_ip_rate_limits(ip_address, attempted_at DESC);

CREATE TABLE auth_captchas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salt CHAR(32) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------------------------------
-- 2. 配置、字典与年度会费规则表 (4 张表)
-- ------------------------------------------------------------------------------

CREATE TABLE system_configs (
  key VARCHAR(64) PRIMARY KEY,
  value_json JSONB NOT NULL,
  description TEXT NOT NULL,
  updated_by UUID NULL REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE dictionary_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dict_type VARCHAR(32) NOT NULL CHECK (dict_type IN ('UNIT_TYPE', 'INDUSTRY')),
  code VARCHAR(64) NOT NULL,
  label VARCHAR(128) NOT NULL,
  synonyms_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (dict_type, code)
);

CREATE TABLE dues_rule_sets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  year INT NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  version INT NOT NULL CHECK (version >= 1),
  due_date DATE NOT NULL,
  reminder_lead_days INT NOT NULL DEFAULT 30
    CHECK (reminder_lead_days >= 0 AND reminder_lead_days <= 365),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  change_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (year, version)
);

CREATE UNIQUE INDEX uq_dues_rule_sets_active_year
  ON dues_rule_sets(year)
  WHERE is_active = TRUE;

CREATE TABLE dues_rule_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id UUID NOT NULL REFERENCES dues_rule_sets(id) ON DELETE CASCADE,
  title_code VARCHAR(32) NOT NULL CHECK (
    title_code IN (
      'PRESIDENT',
      'EXEC_VICE_PRESIDENT',
      'VICE_PRESIDENT',
      'SECRETARY_GENERAL',
      'COUNCIL_MEMBER',
      'MEMBER'
    )
  ),
  annual_amount_fen BIGINT NOT NULL CHECK (annual_amount_fen >= 0),
  UNIQUE (rule_set_id, title_code)
);

-- ------------------------------------------------------------------------------
-- 3. 会员、单位、人员、职务、资格与签批归档表 (11 张表)
-- ------------------------------------------------------------------------------

-- DEC-11: 严格遵守个人信息最小化原则，严禁建身份证号、政治面貌、学历字段
CREATE TABLE persons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(64) NOT NULL CHECK (btrim(name) <> ''),
  gender VARCHAR(16) NULL CHECK (gender IS NULL OR gender IN ('MALE', 'FEMALE', 'UNKNOWN')),
  phone VARCHAR(32) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_persons_name ON persons(name);

CREATE TABLE organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL CHECK (btrim(name) <> ''),
  normalized_name VARCHAR(255) NOT NULL CHECK (normalized_name <> ''),
  unit_type_code VARCHAR(64) NULL,
  industry_code VARCHAR(64) NULL,
  raw_industry_text VARCHAR(128) NULL,
  address TEXT NULL,
  remark TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_organizations_norm_name ON organizations(normalized_name);

CREATE TABLE organization_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  person_id UUID NOT NULL REFERENCES persons(id),
  relation_role VARCHAR(32) NOT NULL
    CHECK (relation_role IN ('MEMBER_SELF', 'LEGAL_REP', 'DAILY_CONTACT', 'OTHER')),
  is_primary_contact BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, person_id, relation_role)
);

CREATE TABLE members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id UUID NOT NULL UNIQUE REFERENCES persons(id),
  archive_no VARCHAR(64) NULL,
  membership_status VARCHAR(24) NOT NULL DEFAULT 'NORMAL'
    CHECK (membership_status IN ('NORMAL', 'WITHDRAWN', 'EXPELLED', 'PENDING_VERIFY')),
  joined_at DATE NULL,
  approved_at DATE NULL,
  remark TEXT NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- DEC-09: 档案编号允许留空，非空时施加唯一约束
CREATE UNIQUE INDEX uq_members_archive_no
  ON members(archive_no)
  WHERE archive_no IS NOT NULL AND btrim(archive_no) <> '';

CREATE TABLE member_organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  relation_type VARCHAR(16) NOT NULL CHECK (relation_type IN ('PRIMARY', 'AFFILIATED')),
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (member_id, organization_id)
);

-- 每位会员最多 1 家主单位；同一家单位可作为多位会员的主单位
CREATE UNIQUE INDEX uq_member_primary_org
  ON member_organizations(member_id)
  WHERE relation_type = 'PRIMARY';

CREATE TABLE member_qualifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  qualification_type VARCHAR(32) NOT NULL
    CHECK (qualification_type IN ('NINGXIA_ORIGIN', 'TIANJIN_ENTERPRISE')),
  result VARCHAR(16) NOT NULL DEFAULT 'PENDING'
    CHECK (result IN ('VERIFIED', 'UNQUALIFIED', 'PENDING')),
  evidence TEXT NULL,
  verified_by UUID NULL REFERENCES users(id),
  verified_at DATE NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (member_id, qualification_type)
);

CREATE TABLE member_title_tenures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  title_code VARCHAR(32) NOT NULL CHECK (
    title_code IN (
      'PRESIDENT',
      'EXEC_VICE_PRESIDENT',
      'VICE_PRESIDENT',
      'SECRETARY_GENERAL',
      'COUNCIL_MEMBER',
      'MEMBER'
    )
  ),
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  started_at DATE NULL,
  ended_at DATE NULL,
  change_reason TEXT NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 同一会员同一时间最多 1 个在任职务
CREATE UNIQUE INDEX uq_member_current_title
  ON member_title_tenures(member_id)
  WHERE is_current = TRUE;

CREATE TABLE member_status_histories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  from_status VARCHAR(24) NOT NULL
    CHECK (from_status IN ('NORMAL', 'WITHDRAWN', 'EXPELLED', 'PENDING_VERIFY')),
  to_status VARCHAR(24) NOT NULL
    CHECK (to_status IN ('NORMAL', 'WITHDRAWN', 'EXPELLED', 'PENDING_VERIFY')),
  reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
  changed_by UUID NOT NULL REFERENCES users(id),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key VARCHAR(255) NOT NULL UNIQUE,
  original_filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(64) NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sha256 CHAR(64) NOT NULL,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE member_approval_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  attachment_id UUID NOT NULL REFERENCES attachments(id),
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  replaced_by_id UUID NULL REFERENCES member_approval_files(id),
  note TEXT NULL,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_member_current_approval_file
  ON member_approval_files(member_id)
  WHERE is_current = TRUE;

CREATE TABLE member_timeline_events (
  id BIGSERIAL PRIMARY KEY,
  member_id UUID NOT NULL REFERENCES members(id),
  event_type VARCHAR(48) NOT NULL,
  summary TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  visibility_scope VARCHAR(24) NOT NULL DEFAULT 'MEMBER_VIEW'
    CHECK (visibility_scope IN ('MEMBER_VIEW', 'COMM_VIEW')),
  actor_user_id UUID NULL REFERENCES users(id),
  actor_display_name VARCHAR(64) NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_timeline_member_time
  ON member_timeline_events(member_id, occurred_at DESC, id DESC);

-- ------------------------------------------------------------------------------
-- 4. 导入、会费应缴、收款、沟通与幂等表 (6 张表)
-- ------------------------------------------------------------------------------

CREATE TABLE import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename VARCHAR(255) NOT NULL,
  file_sha256 CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('PREVIEWED', 'CONFIRMED', 'CANCELLED')),
  ignored_sensitive_headers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary_json JSONB NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by UUID NULL REFERENCES users(id),
  confirmed_at TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX uq_import_confirmed_sha256
  ON import_batches(file_sha256)
  WHERE status = 'CONFIRMED';

CREATE TABLE import_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  row_no INT NOT NULL,
  raw_non_sensitive_json JSONB NOT NULL,
  parsed_json JSONB NOT NULL,
  classification VARCHAR(32) NOT NULL,
  error_reason TEXT NULL,
  conflict_details_json JSONB NULL,
  needs_decision BOOLEAN NOT NULL DEFAULT FALSE,
  decision_action VARCHAR(32) NULL,
  decision_payload_json JSONB NULL,
  result_status VARCHAR(32) NULL,
  result_member_id UUID NULL REFERENCES members(id),
  result_org_id UUID NULL REFERENCES organizations(id),
  UNIQUE (batch_id, row_no)
);

CREATE TABLE dues_assessments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  year INT NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  rule_set_id UUID NOT NULL REFERENCES dues_rule_sets(id),
  primary_org_id_snapshot UUID NOT NULL REFERENCES organizations(id),
  primary_org_name_snapshot VARCHAR(255) NOT NULL,
  title_code_snapshot VARCHAR(32) NULL,
  title_name_snapshot VARCHAR(32) NULL,
  due_date_snapshot DATE NOT NULL,
  expected_amount_fen BIGINT NULL
    CHECK (expected_amount_fen IS NULL OR expected_amount_fen >= 0),
  deferred_due_date DATE NULL
    CHECK (deferred_due_date IS NULL OR deferred_due_date > due_date_snapshot),
  deferral_reason TEXT NULL,
  is_pending_verify BOOLEAN NOT NULL DEFAULT FALSE,
  pending_verify_reason TEXT NULL,
  invoice_status VARCHAR(16) NOT NULL DEFAULT 'UNISSUED'
    CHECK (invoice_status IN ('UNISSUED', 'ISSUED')),
  invoice_no VARCHAR(64) NULL,
  invoice_date DATE NULL,
  certificate_status VARCHAR(16) NOT NULL DEFAULT 'UNISSUED'
    CHECK (certificate_status IN ('UNISSUED', 'ISSUED')),
  certificate_date DATE NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (member_id, year)
);

CREATE INDEX idx_dues_assessments_year ON dues_assessments(year);

CREATE TABLE dues_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id UUID NOT NULL REFERENCES dues_assessments(id),
  amount_fen BIGINT NOT NULL CHECK (amount_fen > 0),
  paid_at DATE NOT NULL,
  payment_method VARCHAR(24) NOT NULL
    CHECK (payment_method IN ('BANK_TRANSFER', 'CASH', 'WECHAT', 'OTHER')),
  voucher_no VARCHAR(128) NULL CHECK (voucher_no IS NULL OR btrim(voucher_no) <> ''),
  payer_name VARCHAR(128) NULL,
  remark TEXT NULL,
  is_split_voucher BOOLEAN NOT NULL DEFAULT FALSE,
  is_overpaid_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  overpaid_reason TEXT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'VOIDED')),
  recorded_by UUID NOT NULL REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_by UUID NULL REFERENCES users(id),
  voided_at TIMESTAMPTZ NULL,
  void_reason TEXT NULL,
  CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by IS NULL)
    OR (
      status = 'VOIDED'
      AND voided_at IS NOT NULL
      AND voided_by IS NOT NULL
      AND void_reason IS NOT NULL
      AND btrim(void_reason) <> ''
    )
  ),
  CHECK (
    NOT is_overpaid_confirmed
    OR (overpaid_reason IS NOT NULL AND btrim(overpaid_reason) <> '')
  )
);

-- 同应缴有效凭证号唯一；作废后自动释放，支持原凭证号重录
CREATE UNIQUE INDEX uq_dues_payments_active_voucher
  ON dues_payments(assessment_id, voucher_no)
  WHERE status = 'ACTIVE' AND voucher_no IS NOT NULL;

-- 加速跨应缴拆分查询与按应缴汇总
CREATE INDEX idx_dues_payments_voucher_active
  ON dues_payments(voucher_no)
  WHERE status = 'ACTIVE' AND voucher_no IS NOT NULL;

CREATE INDEX idx_dues_payments_assessment_id
  ON dues_payments(assessment_id);

CREATE TABLE dues_communications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq_no BIGSERIAL NOT NULL UNIQUE,
  assessment_id UUID NOT NULL REFERENCES dues_assessments(id),
  member_id UUID NOT NULL REFERENCES members(id),
  comm_date DATE NOT NULL,
  method VARCHAR(24) NOT NULL CHECK (method IN ('PHONE', 'WECHAT', 'IN_PERSON', 'OTHER')),
  contact_person VARCHAR(64) NULL,
  reply_type VARCHAR(24) NOT NULL
    CHECK (reply_type IN ('PROMISED_PAY', 'REQUEST_DEFER', 'NO_REPLY', 'REFUSED', 'OTHER')),
  promised_pay_date DATE NULL,
  next_follow_up_date DATE NULL,
  content TEXT NOT NULL CHECK (btrim(content) <> ''),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (reply_type <> 'PROMISED_PAY' OR promised_pay_date IS NOT NULL)
);

CREATE INDEX idx_dues_comm_latest
  ON dues_communications(assessment_id, comm_date DESC, seq_no DESC);

CREATE TABLE idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID NOT NULL REFERENCES users(id),
  scope VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('PROCESSING', 'COMPLETED')),
  response_status INT NULL,
  response_body_json JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '24 hours',
  UNIQUE (actor_user_id, scope, idempotency_key)
);

-- ------------------------------------------------------------------------------
-- 5. 只追加、不可篡改且脱敏的审计日志表 (1 张表 + 防篡改触发器)
-- ------------------------------------------------------------------------------

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_user_id UUID NULL,
  actor_username VARCHAR(64) NOT NULL,
  actor_role VARCHAR(64) NOT NULL,
  action VARCHAR(64) NOT NULL,
  target_type VARCHAR(64) NOT NULL,
  target_id VARCHAR(128) NULL,
  target_label VARCHAR(255) NULL,
  before_json JSONB NULL,
  after_json JSONB NULL,
  reason TEXT NULL,
  request_id VARCHAR(64) NOT NULL,
  ip_address VARCHAR(64) NULL,
  user_agent TEXT NULL
);

CREATE INDEX idx_audit_logs_occurred_at
  ON audit_logs(occurred_at DESC, id DESC);

CREATE INDEX idx_audit_logs_actor_action
  ON audit_logs(actor_username, action);

CREATE INDEX idx_audit_logs_target
  ON audit_logs(target_type, target_id);

CREATE OR REPLACE FUNCTION fn_prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is forbidden', TG_OP
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION fn_prevent_audit_log_mutation();
