-- ==============================================================================
-- Migration: 0005_m3_operations_and_governance.sql
-- Description: M3-A 商会核心运营与治理闭环只向前追加迁移 —
--              扩展 dictionary_items.dict_type (ACTIVITY_TYPE / RESOURCE_TAG) 及默认种子、
--              追加 7 项 M3 权限码默认角色授权（21 → 28）、
--              追加 2 项欠费退会候选配置（DEC-27）、
--              新建全部 11 张 M3 业务表与硬性 CHECK / UNIQUE / FK / 索引约束，
--              并为 chamber_app 补充最小 DML 权限（不含 TRUNCATE，audit_logs 触发器完好）。
-- Spec: specs/06-第三期运营与治理功能规格与数据模型.md §二、§三、§五
-- Dec anchors: DEC-26, DEC-27, DEC-28, DEC-29, DEC-30
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. 扩展 dictionary_items.dict_type CHECK 约束并预置 ACTIVITY_TYPE (7) & RESOURCE_TAG (8)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.dictionary_items'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%dict_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.dictionary_items DROP CONSTRAINT IF EXISTS %I', c_name);
  END LOOP;

  ALTER TABLE public.dictionary_items
    ADD CONSTRAINT dictionary_items_dict_type_check
    CHECK (dict_type IN ('UNIT_TYPE', 'INDUSTRY', 'ACTIVITY_TYPE', 'RESOURCE_TAG'));
END $$;

INSERT INTO dictionary_items (dict_type, code, label, synonyms_json, sort_order, is_active) VALUES
  -- 7 类默认活动类型（ACTIVITY_TYPE）
  ('ACTIVITY_TYPE', 'GENERAL_ASSEMBLY',  '会员大会 / 理事会', '["年会", "会员大会", "理事会", "会长办公会"]'::jsonb,       10, TRUE),
  ('ACTIVITY_TYPE', 'POLICY_SEMINAR',    '政策宣讲与政企座谈', '["政企座谈", "政策宣讲", "座谈会", "政策解读"]'::jsonb,   20, TRUE),
  ('ACTIVITY_TYPE', 'BUSINESS_MATCHING', '商贸对接与项目路演', '["对接会", "项目路演", "招商对接", "银企对接"]'::jsonb,   30, TRUE),
  ('ACTIVITY_TYPE', 'MEMBER_VISIT',      '走进会员企业走访',   '["企业走访", "互访交流", "走访调研"]'::jsonb,             40, TRUE),
  ('ACTIVITY_TYPE', 'TRAINING_FORUM',    '专题培训与行业沙龙', '["培训", "沙龙", "论坛", "讲座"]'::jsonb,                 50, TRUE),
  ('ACTIVITY_TYPE', 'PUBLIC_WELFARE',    '公益慈善与党建活动', '["公益", "慈善", "党建", "慰问"]'::jsonb,                 60, TRUE),
  ('ACTIVITY_TYPE', 'OTHER',             '其他活动',           '["其他", "综合活动"]'::jsonb,                             70, TRUE),

  -- 8 类默认企业资源标签（RESOURCE_TAG）
  ('RESOURCE_TAG', 'FINANCING_CHANNEL', '融资与银行渠道',     '["银行", "授信", "融资", "贷款", "基金"]'::jsonb,         10, TRUE),
  ('RESOURCE_TAG', 'GOV_POLICY',        '政策与园区资源',     '["园区", "招商", "补贴", "政府对接"]'::jsonb,             20, TRUE),
  ('RESOURCE_TAG', 'SUPPLY_CHAIN',      '供应链与渠道合作',   '["供应链", "渠道", "采购", "经销", "物流"]'::jsonb,       30, TRUE),
  ('RESOURCE_TAG', 'LEGAL_TAX',         '财税法律专业服务',   '["法务", "律所", "财税", "审计", "合规"]'::jsonb,         40, TRUE),
  ('RESOURCE_TAG', 'TECH_DIGITAL',      '数字化与技术赋能',   '["软件", "数字化", "AI", "信息化", "研发"]'::jsonb,       50, TRUE),
  ('RESOURCE_TAG', 'NINGXIA_PRODUCTS',  '宁夏特色产品与文旅', '["枸杞", "红酒", "宁夏特产", "滩羊", "文旅"]'::jsonb,     60, TRUE),
  ('RESOURCE_TAG', 'BRAND_MEDIA',       '品牌宣传与媒体资源', '["媒体", "广告", "宣传", "会展", "品牌"]'::jsonb,         70, TRUE),
  ('RESOURCE_TAG', 'TALENT_TRAINING',   '人才招聘与培训资源', '["人才", "招聘", "校企合作", "培训"]'::jsonb,             80, TRUE)
ON CONFLICT (dict_type, code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 2. 追加 7 项 M3 权限码默认角色授权种子（21 → 28 项权限码，Spec 06 §2.1）
-- ------------------------------------------------------------------------------
INSERT INTO role_permissions (role_code, permission_code) VALUES
  -- COUNCIL_CHAIR (+7 -> 26 项)
  ('COUNCIL_CHAIR', 'activities:read'),
  ('COUNCIL_CHAIR', 'activities:write'),
  ('COUNCIL_CHAIR', 'sponsorships:finance'),
  ('COUNCIL_CHAIR', 'services:read'),
  ('COUNCIL_CHAIR', 'services:write'),
  ('COUNCIL_CHAIR', 'roles:manage'),
  ('COUNCIL_CHAIR', 'members:withdrawal_review'),

  -- SECRETARY_GENERAL (+7 -> 26 项)
  ('SECRETARY_GENERAL', 'activities:read'),
  ('SECRETARY_GENERAL', 'activities:write'),
  ('SECRETARY_GENERAL', 'sponsorships:finance'),
  ('SECRETARY_GENERAL', 'services:read'),
  ('SECRETARY_GENERAL', 'services:write'),
  ('SECRETARY_GENERAL', 'roles:manage'),
  ('SECRETARY_GENERAL', 'members:withdrawal_review'),

  -- FINANCE (+1 -> 4 项：仅资金赞助裁剪核对与到账确认，不可作废，DEC-28)
  ('FINANCE', 'sponsorships:finance'),

  -- PRESIDENT (+2 -> 6 项：活动与服务只读)
  ('PRESIDENT', 'activities:read'),
  ('PRESIDENT', 'services:read'),

  -- EXEC_VICE_PRESIDENT (+2 -> 6 项：与会长默认一致)
  ('EXEC_VICE_PRESIDENT', 'activities:read'),
  ('EXEC_VICE_PRESIDENT', 'services:read')
  -- VICE_PRESIDENT 仍保持 0 项默认权限，可由理事长/秘书长经 F11 动态授权
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. 追加 2 项欠费退会候选配置项（DEC-27）
-- ------------------------------------------------------------------------------
INSERT INTO system_configs (key, value_json, description) VALUES
  (
    'withdrawal_candidate_consecutive_years',
    '2'::jsonb,
    'DEC-27: 欠费退会候选名单要求的连续无故逾期自然年数（默认 2，支持 2–5）'
  ),
  (
    'withdrawal_candidate_require_zero_paid',
    'true'::jsonb,
    'DEC-27: 欠费退会候选名单是否仅纳入有效实收严格为 0 的逾期年度（默认 true，最保守口径）'
  )
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 4. 新建全部 11 张 M3 核心业务表与硬性物理约束（Spec 06 §五.2）
-- ------------------------------------------------------------------------------

-- 4.1 单位资源标签关联表
CREATE TABLE IF NOT EXISTS organization_resource_tags (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  tag_code VARCHAR(64) NOT NULL CHECK (btrim(tag_code) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, tag_code)
);

CREATE INDEX IF NOT EXISTS idx_org_resource_tags_code
  ON organization_resource_tags(tag_code);

-- 4.2 商会活动主表
CREATE TABLE IF NOT EXISTS activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(160) NOT NULL CHECK (btrim(title) <> ''),
  activity_type_code VARCHAR(64) NOT NULL CHECK (btrim(activity_type_code) <> ''),
  start_date DATE NOT NULL,
  end_date DATE NULL CHECK (end_date IS NULL OR end_date >= start_date),
  location VARCHAR(200) NULL,
  host_org VARCHAR(160) NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'ONGOING', 'COMPLETED', 'CANCELLED')),
  summary TEXT NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activities_start_date
  ON activities(start_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activities_type_status
  ON activities(activity_type_code, status);

-- 4.3 活动报名与出席表（硬区分本人出席 MEMBER_SELF 与委派代表 DELEGATED）
CREATE TABLE IF NOT EXISTS activity_attendances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES members(id),
  organization_id UUID NOT NULL REFERENCES organizations(id),
  attendance_mode VARCHAR(16) NOT NULL
    CHECK (attendance_mode IN ('MEMBER_SELF', 'DELEGATED')),
  attendee_name VARCHAR(64) NOT NULL CHECK (btrim(attendee_name) <> ''),
  delegate_role VARCHAR(64) NULL,
  attendance_status VARCHAR(16) NOT NULL DEFAULT 'REGISTERED'
    CHECK (attendance_status IN ('REGISTERED', 'ATTENDED', 'ABSENT', 'CANCELLED')),
  remark TEXT NULL,
  recorded_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (activity_id, member_id, attendee_name),
  CHECK (
    (attendance_mode = 'MEMBER_SELF' AND delegate_role IS NULL)
    OR (
      attendance_mode = 'DELEGATED'
      AND delegate_role IS NOT NULL
      AND btrim(delegate_role) <> ''
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_activity_attendances_activity_status
  ON activity_attendances(activity_id, attendance_status);

CREATE INDEX IF NOT EXISTS idx_activity_attendances_member
  ON activity_attendances(member_id);

CREATE INDEX IF NOT EXISTS idx_activity_attendances_org
  ON activity_attendances(organization_id);

-- 4.4 企业赞助表（资金 CASH 与实物 IN_KIND 严格区分，独立于会费表，DEC-28）
CREATE TABLE IF NOT EXISTS activity_sponsorships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NULL REFERENCES activities(id) ON DELETE SET NULL,
  organization_id UUID NULL REFERENCES organizations(id),
  external_sponsor_name VARCHAR(200) NULL,
  member_id UUID NULL REFERENCES members(id),
  sponsorship_type VARCHAR(16) NOT NULL CHECK (sponsorship_type IN ('CASH', 'IN_KIND')),
  cash_amount_fen BIGINT NULL CHECK (cash_amount_fen IS NULL OR cash_amount_fen > 0),
  item_description VARCHAR(255) NULL,
  item_quantity VARCHAR(64) NULL,
  estimated_value_fen BIGINT NULL CHECK (estimated_value_fen IS NULL OR estimated_value_fen > 0),
  status VARCHAR(16) NOT NULL DEFAULT 'PLEDGED'
    CHECK (status IN ('PLEDGED', 'RECEIVED', 'VOIDED')),
  received_at DATE NULL,
  payment_method VARCHAR(24) NULL
    CHECK (payment_method IS NULL OR payment_method IN ('BANK_TRANSFER', 'CASH', 'WECHAT', 'OTHER')),
  voucher_no VARCHAR(128) NULL CHECK (voucher_no IS NULL OR btrim(voucher_no) <> ''),
  payer_name VARCHAR(128) NULL,
  internal_remark TEXT NULL,
  void_reason TEXT NULL,
  voided_by UUID NULL REFERENCES users(id),
  voided_at TIMESTAMPTZ NULL,
  recorded_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    organization_id IS NOT NULL
    OR (external_sponsor_name IS NOT NULL AND btrim(external_sponsor_name) <> '')
  ),
  CHECK (
    (
      sponsorship_type = 'CASH'
      AND cash_amount_fen IS NOT NULL
      AND item_description IS NULL
      AND estimated_value_fen IS NULL
    )
    OR (
      sponsorship_type = 'IN_KIND'
      AND cash_amount_fen IS NULL
      AND item_description IS NOT NULL
      AND btrim(item_description) <> ''
    )
  ),
  CHECK (
    (status <> 'VOIDED' AND voided_at IS NULL AND voided_by IS NULL)
    OR (
      status = 'VOIDED'
      AND void_reason IS NOT NULL
      AND btrim(void_reason) <> ''
    )
  ),
  CHECK (
    NOT (sponsorship_type = 'CASH' AND status = 'RECEIVED')
    OR (received_at IS NOT NULL AND payment_method IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_activity_sponsorships_activity
  ON activity_sponsorships(activity_id);

CREATE INDEX IF NOT EXISTS idx_activity_sponsorships_type_status
  ON activity_sponsorships(sponsorship_type, status);

CREATE INDEX IF NOT EXISTS idx_activity_sponsorships_org
  ON activity_sponsorships(organization_id);

-- 4.5 宣传报道与对外报送表（外链严格 ^https?:// 防 XSS）
CREATE TABLE IF NOT EXISTS activity_publicities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id UUID NULL REFERENCES activities(id) ON DELETE SET NULL,
  channel_type VARCHAR(24) NOT NULL
    CHECK (channel_type IN ('WECHAT_OFFICIAL', 'WEBSITE', 'MEDIA', 'GOV_REPORT', 'OTHER')),
  title VARCHAR(200) NOT NULL CHECK (btrim(title) <> ''),
  published_at DATE NOT NULL,
  platform_name VARCHAR(160) NOT NULL CHECK (btrim(platform_name) <> ''),
  external_url TEXT NULL CHECK (external_url IS NULL OR external_url ~ '^https?://'),
  remark TEXT NULL,
  recorded_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_activity_publicities_activity
  ON activity_publicities(activity_id);

CREATE INDEX IF NOT EXISTS idx_activity_publicities_published
  ON activity_publicities(published_at DESC);

-- 4.6 来访接待表（三类对象 MEMBER / NON_MEMBER / GOVERNMENT 严格区分）
CREATE TABLE IF NOT EXISTS service_visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_date DATE NOT NULL,
  party_type VARCHAR(16) NOT NULL CHECK (party_type IN ('MEMBER', 'NON_MEMBER', 'GOVERNMENT')),
  member_id UUID NULL REFERENCES members(id),
  organization_id UUID NULL REFERENCES organizations(id),
  external_party_name VARCHAR(200) NULL,
  visitor_name VARCHAR(64) NOT NULL CHECK (btrim(visitor_name) <> ''),
  host_user_id UUID NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL CHECK (btrim(purpose) <> ''),
  internal_remark TEXT NULL,
  converted_request_id UUID NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (party_type = 'MEMBER' AND member_id IS NOT NULL)
    OR (
      party_type IN ('NON_MEMBER', 'GOVERNMENT')
      AND member_id IS NULL
      AND external_party_name IS NOT NULL
      AND btrim(external_party_name) <> ''
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_service_visits_date
  ON service_visits(visit_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_visits_party
  ON service_visits(party_type, member_id);

-- 4.7 企业/政府诉求主表（6 态流转 + internal_remark 与 public_reply 物理隔离，DEC-30）
CREATE TABLE IF NOT EXISTS service_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(160) NOT NULL CHECK (btrim(title) <> ''),
  party_type VARCHAR(16) NOT NULL CHECK (party_type IN ('MEMBER', 'NON_MEMBER', 'GOVERNMENT')),
  member_id UUID NULL REFERENCES members(id),
  organization_id UUID NULL REFERENCES organizations(id),
  external_party_name VARCHAR(200) NULL,
  source_visit_id UUID NULL UNIQUE REFERENCES service_visits(id),
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'IN_PROGRESS', 'ON_HOLD', 'TRANSFERRED', 'RESOLVED', 'CLOSED')),
  owner_user_id UUID NOT NULL REFERENCES users(id),
  description TEXT NOT NULL CHECK (btrim(description) <> ''),
  next_plan TEXT NULL,
  next_follow_up_date DATE NULL,
  internal_remark TEXT NULL,
  public_reply TEXT NULL,
  feedback_rating SMALLINT NULL CHECK (feedback_rating IS NULL OR feedback_rating BETWEEN 1 AND 5),
  feedback_comment TEXT NULL,
  created_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (party_type = 'MEMBER' AND member_id IS NOT NULL)
    OR (
      party_type IN ('NON_MEMBER', 'GOVERNMENT')
      AND member_id IS NULL
      AND external_party_name IS NOT NULL
      AND btrim(external_party_name) <> ''
    )
  )
);

-- 补齐 service_visits.converted_request_id 外键（幂等安全）
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_service_visits_converted_request'
      AND conrelid = 'public.service_visits'::regclass
  ) THEN
    ALTER TABLE public.service_visits
      ADD CONSTRAINT fk_service_visits_converted_request
      FOREIGN KEY (converted_request_id) REFERENCES public.service_requests(id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_service_requests_status
  ON service_requests(status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_requests_party
  ON service_requests(party_type, member_id);

CREATE INDEX IF NOT EXISTS idx_service_requests_owner
  ON service_requests(owner_user_id);

-- 4.8 诉求跟进与状态流转日志表
CREATE TABLE IF NOT EXISTS service_request_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES service_requests(id) ON DELETE CASCADE,
  action_type VARCHAR(24) NOT NULL
    CHECK (action_type IN ('CREATED', 'STATUS_CHANGED', 'FOLLOW_UP', 'REPLY_UPDATED', 'FEEDBACK_RECORDED')),
  from_status VARCHAR(16) NULL
    CHECK (from_status IS NULL OR from_status IN ('PENDING', 'IN_PROGRESS', 'ON_HOLD', 'TRANSFERRED', 'RESOLVED', 'CLOSED')),
  to_status VARCHAR(16) NULL
    CHECK (to_status IS NULL OR to_status IN ('PENDING', 'IN_PROGRESS', 'ON_HOLD', 'TRANSFERRED', 'RESOLVED', 'CLOSED')),
  note TEXT NOT NULL CHECK (btrim(note) <> ''),
  operator_user_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_service_request_logs_req_time
  ON service_request_logs(request_id, created_at DESC, id DESC);

-- 4.9 服务成果主表（未知金额存 NULL 绝不填 0；填金额必填口径说明，DEC-29）
CREATE TABLE IF NOT EXISTS service_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(200) NOT NULL CHECK (btrim(title) <> ''),
  outcome_date DATE NOT NULL,
  category_code VARCHAR(32) NOT NULL
    CHECK (category_code IN (
      'POLICY_COORDINATION',
      'FINANCING_MATCH',
      'BUSINESS_MATCH',
      'RIGHTS_PROTECTION',
      'GOV_COMMUNICATION',
      'OTHER'
    )),
  request_id UUID NULL REFERENCES service_requests(id) ON DELETE SET NULL,
  summary TEXT NOT NULL CHECK (btrim(summary) <> ''),
  amount_fen BIGINT NULL CHECK (amount_fen IS NULL OR amount_fen > 0),
  amount_basis VARCHAR(128) NULL,
  internal_remark TEXT NULL,
  recorded_by UUID NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    amount_fen IS NULL
    OR (amount_basis IS NOT NULL AND btrim(amount_basis) <> '')
  )
);

CREATE INDEX IF NOT EXISTS idx_service_outcomes_date
  ON service_outcomes(outcome_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_outcomes_request
  ON service_outcomes(request_id);

-- 4.10 服务成果关联对象子表（支持 1..N 家会员/非会员/政府对象，同成果唯一防重）
CREATE TABLE IF NOT EXISTS service_outcome_parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outcome_id UUID NOT NULL REFERENCES service_outcomes(id) ON DELETE CASCADE,
  party_type VARCHAR(16) NOT NULL CHECK (party_type IN ('MEMBER', 'NON_MEMBER', 'GOVERNMENT')),
  member_id UUID NULL REFERENCES members(id),
  organization_id UUID NULL REFERENCES organizations(id),
  external_party_name VARCHAR(200) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (party_type = 'MEMBER' AND member_id IS NOT NULL)
    OR (
      party_type IN ('NON_MEMBER', 'GOVERNMENT')
      AND member_id IS NULL
      AND external_party_name IS NOT NULL
      AND btrim(external_party_name) <> ''
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_service_outcome_party_member
  ON service_outcome_parties(outcome_id, member_id)
  WHERE member_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_service_outcome_party_org
  ON service_outcome_parties(outcome_id, organization_id)
  WHERE organization_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_service_outcome_party_external
  ON service_outcome_parties(outcome_id, party_type, external_party_name)
  WHERE external_party_name IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_service_outcome_parties_outcome
  ON service_outcome_parties(outcome_id);

CREATE INDEX IF NOT EXISTS idx_service_outcome_parties_member
  ON service_outcome_parties(member_id);

-- 4.11 欠费退会候选人工复核记录表（严禁自动退会，全部人工处置留痕，DEC-27）
CREATE TABLE IF NOT EXISTS withdrawal_candidate_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES members(id),
  as_of_year INT NOT NULL CHECK (as_of_year BETWEEN 2000 AND 2100),
  qualifying_years_json JSONB NOT NULL,
  action VARCHAR(24) NOT NULL CHECK (action IN ('CONFIRM_WITHDRAW', 'DEFER_REVIEW')),
  reason TEXT NOT NULL CHECK (btrim(reason) <> ''),
  next_review_date DATE NULL,
  reviewed_by UUID NOT NULL REFERENCES users(id),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_withdrawal_reviews_member_year
  ON withdrawal_candidate_reviews(member_id, as_of_year, reviewed_at DESC);

-- ------------------------------------------------------------------------------
-- 5. 为既有 chamber_app 角色补充全部 11 张新表最小必要 DML 权限（不含 TRUNCATE）
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chamber_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
      public.organization_resource_tags,
      public.activities,
      public.activity_attendances,
      public.activity_sponsorships,
      public.activity_publicities,
      public.service_visits,
      public.service_requests,
      public.service_request_logs,
      public.service_outcomes,
      public.service_outcome_parties,
      public.withdrawal_candidate_reviews
    TO chamber_app;
  END IF;
END $$;
