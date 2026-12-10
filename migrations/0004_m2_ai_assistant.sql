-- ==============================================================================
-- Migration: 0004_m2_ai_assistant.sql
-- Description: M2 AI 助手只向前追加迁移 — 新增 ai:use 权限（仅授理事长与秘书长）、
--              3 项 AI 系统配置（DEC-20 / DEC-21）及 4 张 AI 业务表与索引
-- Spec: specs/05-第二期AI助手功能规格与数据模型.md §五
-- Dec anchors: DEC-20 (ai_mask_phone_for_llm), DEC-21 (ai_daily_budget_fen, ai_daily_request_limit)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. 权限种子追加：ai:use 严格仅授予理事长与秘书长（其余 4 角色绝不授予）
-- ------------------------------------------------------------------------------
INSERT INTO role_permissions (role_code, permission_code) VALUES
  ('COUNCIL_CHAIR',     'ai:use'),
  ('SECRETARY_GENERAL', 'ai:use')
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 2. 系统配置种子追加：每日费用/次数熔断上限与大模型手机号脱敏开关 (DEC-20, DEC-21)
-- ------------------------------------------------------------------------------
INSERT INTO system_configs (key, value_json, description) VALUES
  (
    'ai_daily_budget_fen',
    '2000'::jsonb,
    'DEC-21: 每日全系统 AI 调用费用熔断上限（单位：分，默认 2000 即 20.00 元）'
  ),
  (
    'ai_daily_request_limit',
    '200'::jsonb,
    'DEC-21: 每日全系统 AI 最大调用次数熔断上限（默认 200 次）'
  ),
  (
    'ai_mask_phone_for_llm',
    'true'::jsonb,
    'DEC-20: 只读查询工具返回给大模型的结构化载荷是否默认掩码脱敏手机号'
  )
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. AI 助手业务表 (4 张表：ai_conversations, ai_messages, ai_drafts, ai_usage_logs)
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS ai_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  title VARCHAR(120) NOT NULL CHECK (btrim(title) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_updated
  ON ai_conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('USER', 'ASSISTANT')),
  content TEXT NOT NULL,
  tool_calls_json JSONB NULL,
  fact_cards_json JSONB NULL,
  citations_json JSONB NULL,
  numeric_check_json JSONB NULL,
  is_blocked_intent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conv_created
  ON ai_messages(conversation_id, created_at ASC);

CREATE TABLE IF NOT EXISTS ai_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  draft_type VARCHAR(32) NOT NULL
    CHECK (draft_type IN ('COMMUNICATION', 'MEMBER_FROM_PHOTO')),
  status VARCHAR(16) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'CONFIRMED', 'DISCARDED', 'EXPIRED')),
  source_text TEXT NULL,
  source_attachment_id UUID NULL REFERENCES attachments(id),
  draft_payload_json JSONB NOT NULL,
  warnings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  confirmed_target_type VARCHAR(32) NULL
    CHECK (confirmed_target_type IS NULL OR confirmed_target_type IN ('DUES_COMMUNICATION', 'MEMBER')),
  confirmed_target_id UUID NULL,
  confirmed_by UUID NULL REFERENCES users(id),
  confirmed_at TIMESTAMPTZ NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '7 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_drafts_user_status
  ON ai_drafts(user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id BIGSERIAL PRIMARY KEY,
  usage_date DATE NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id),
  operation_type VARCHAR(32) NOT NULL
    CHECK (operation_type IN ('CHAT_QUERY', 'DRAFT_COMM', 'DRAFT_MEMBER_PHOTO')),
  provider VARCHAR(32) NOT NULL,
  model VARCHAR(64) NOT NULL,
  prompt_tokens INT NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens INT NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  cache_hit_tokens INT NOT NULL DEFAULT 0 CHECK (cache_hit_tokens >= 0),
  estimated_cost_micro_yuan BIGINT NOT NULL DEFAULT 0 CHECK (estimated_cost_micro_yuan >= 0),
  estimated_cost_fen INT NOT NULL DEFAULT 0 CHECK (estimated_cost_fen >= 0),
  latency_ms INT NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  status VARCHAR(16) NOT NULL
    CHECK (status IN ('SUCCESS', 'ERROR', 'BLOCKED_BUDGET', 'BLOCKED_INTENT', 'REJECTED_ID_CARD')),
  error_code VARCHAR(64) NULL,
  request_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_date_status
  ON ai_usage_logs(usage_date, status);
