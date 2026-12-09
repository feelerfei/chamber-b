-- ==============================================================================
-- 天津市宁夏商会会员管理与服务系统 — 审计日志防 TRUNCATE 加固迁移
-- 迁移编号：0003（严格向前追加，绝不修改历史迁移 0001 / 0002）
-- 对应规格：Spec 03 §2.5 (#27 audit_logs) & T9 M-02
-- ==============================================================================

DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs;

CREATE TRIGGER trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION fn_prevent_audit_log_mutation();
