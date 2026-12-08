-- ==============================================================================
-- Migration: 0002_seed_roles_and_defaults.sql
-- Description: 幂等写入 6 个系统角色、20 项 RBAC 权限矩阵、默认系统配置、
--              8 类单位类型、16 类标准行业（含同义词）及 2025/2026/2027 默认会费规则
-- Spec: specs/02-第一期功能规格与接口契约.md 第二章, specs/04-待决与默认口径登记册.md
-- Dec anchors: DEC-01, DEC-02, DEC-04, DEC-05, DEC-06, DEC-07, DEC-10, DEC-14
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. 6 个首期内部系统角色 (DEC-02)
-- ------------------------------------------------------------------------------
INSERT INTO roles (code, name, default_route, is_system) VALUES
  ('COUNCIL_CHAIR',       '理事长',     '/workbench', TRUE),
  ('SECRETARY_GENERAL',   '秘书长',     '/workbench', TRUE),
  ('FINANCE',             '财务',       '/dues',      TRUE),
  ('PRESIDENT',           '会长',       '/stats',     TRUE),
  ('EXEC_VICE_PRESIDENT', '常务副会长', '/stats',     TRUE),
  ('VICE_PRESIDENT',      '其他副会长', '/no-access', TRUE)
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 2. 20 项 RBAC 权限矩阵 (严格对照 specs/02 第二章 2.2, DEC-02, DEC-05, DEC-07)
-- ------------------------------------------------------------------------------
INSERT INTO role_permissions (role_code, permission_code) VALUES
  -- COUNCIL_CHAIR (理事长: 18 项，不含财务专用视图/导出)
  ('COUNCIL_CHAIR', 'workbench:read'),
  ('COUNCIL_CHAIR', 'members:read'),
  ('COUNCIL_CHAIR', 'members:read_phone'),
  ('COUNCIL_CHAIR', 'members:write'),
  ('COUNCIL_CHAIR', 'members:status_change'),
  ('COUNCIL_CHAIR', 'members:import'),
  ('COUNCIL_CHAIR', 'dues:read_full'),
  ('COUNCIL_CHAIR', 'dues:generate'),
  ('COUNCIL_CHAIR', 'dues:manage'),
  ('COUNCIL_CHAIR', 'dues:comm_read'),
  ('COUNCIL_CHAIR', 'dues:comm_write'),
  ('COUNCIL_CHAIR', 'dues:payment_create'),
  ('COUNCIL_CHAIR', 'dues:payment_void'),
  ('COUNCIL_CHAIR', 'dues:export_full'),
  ('COUNCIL_CHAIR', 'stats:read'),
  ('COUNCIL_CHAIR', 'audit:read'),
  ('COUNCIL_CHAIR', 'config:manage'),
  ('COUNCIL_CHAIR', 'users:manage'),

  -- SECRETARY_GENERAL (秘书长: 18 项，与理事长权限一致)
  ('SECRETARY_GENERAL', 'workbench:read'),
  ('SECRETARY_GENERAL', 'members:read'),
  ('SECRETARY_GENERAL', 'members:read_phone'),
  ('SECRETARY_GENERAL', 'members:write'),
  ('SECRETARY_GENERAL', 'members:status_change'),
  ('SECRETARY_GENERAL', 'members:import'),
  ('SECRETARY_GENERAL', 'dues:read_full'),
  ('SECRETARY_GENERAL', 'dues:generate'),
  ('SECRETARY_GENERAL', 'dues:manage'),
  ('SECRETARY_GENERAL', 'dues:comm_read'),
  ('SECRETARY_GENERAL', 'dues:comm_write'),
  ('SECRETARY_GENERAL', 'dues:payment_create'),
  ('SECRETARY_GENERAL', 'dues:payment_void'),
  ('SECRETARY_GENERAL', 'dues:export_full'),
  ('SECRETARY_GENERAL', 'stats:read'),
  ('SECRETARY_GENERAL', 'audit:read'),
  ('SECRETARY_GENERAL', 'config:manage'),
  ('SECRETARY_GENERAL', 'users:manage'),

  -- FINANCE (财务: 3 项，严格字段隔离，禁止作废/查手机/查沟通/看统计)
  ('FINANCE', 'dues:read_finance'),
  ('FINANCE', 'dues:payment_create'),
  ('FINANCE', 'dues:export_finance'),

  -- PRESIDENT (会长: 4 项全局只读，无手机号、无审计、无工作台、无写入导出)
  ('PRESIDENT', 'members:read'),
  ('PRESIDENT', 'dues:read_full'),
  ('PRESIDENT', 'dues:comm_read'),
  ('PRESIDENT', 'stats:read'),

  -- EXEC_VICE_PRESIDENT (常务副会长: 4 项，首期与会长完全一致，见 DEC-02)
  ('EXEC_VICE_PRESIDENT', 'members:read'),
  ('EXEC_VICE_PRESIDENT', 'dues:read_full'),
  ('EXEC_VICE_PRESIDENT', 'dues:comm_read'),
  ('EXEC_VICE_PRESIDENT', 'stats:read')
  -- VICE_PRESIDENT (其他副会长: 0 项业务权限，登录后引导至 /no-access)
ON CONFLICT (role_code, permission_code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 3. 默认系统配置项 (DEC-01, DEC-04, DEC-06)
-- ------------------------------------------------------------------------------
INSERT INTO system_configs (key, value_json, description) VALUES
  (
    'import_allow_blank_title',
    'true'::jsonb,
    'DEC-01: Excel 导入时职务单元格完全空白是否允许导入为暂无在任职务'
  ),
  (
    'title_ratio_divisor',
    '3'::jsonb,
    'DEC-04: 职务比例上限除数（默认 1/3，即除数 3，向下取整）'
  ),
  (
    'title_ratio_mode',
    '"DEFAULT_PRD_V1"'::jsonb,
    'DEC-04: 职务 1/3 比例默认计数口径版本'
  ),
  (
    'default_reminder_lead_days',
    '30'::jsonb,
    '默认会费到期提醒提前天数（自然日）'
  ),
  (
    'import_sensitive_header_keywords',
    '["身份证", "证件", "手机", "电话"]'::jsonb,
    'Excel 名单导入时强制忽略并提醒脱敏的敏感表头关键词'
  ),
  (
    'import_header_synonyms',
    '{
      "seq": ["序号", "编号", "No", "NO"],
      "name": ["姓名", "会员姓名", "名字", "联系人姓名"],
      "title": ["职务", "商会职务", "担任职务", "头衔"],
      "orgName": ["单位名称", "企业名称", "公司名称", "单位", "主单位名称", "工作单位"],
      "industry": ["行业", "所属行业", "主营行业", "行业类别"],
      "unitType": ["单位类型", "机构类型", "企业类型"]
    }'::jsonb,
    'Excel 名单导入表头同义词映射配置'
  ),
  (
    'finance_export_columns',
    '{
      "assessments": [
        "year",
        "primaryOrgNameSnapshot",
        "titleNameSnapshot",
        "expectedAmountYuan",
        "paidAmountYuan",
        "unpaidAmountYuan",
        "overpaidAmountYuan",
        "statusLabel",
        "dueDateSnapshot",
        "deferredDueDate"
      ],
      "payments": [
        "year",
        "primaryOrgNameSnapshot",
        "paidAt",
        "amountYuan",
        "paymentMethodLabel",
        "voucherNo",
        "payerName",
        "statusLabel"
      ]
    }'::jsonb,
    'DEC-06: 财务裁剪版会费台账与收款流水导出列白名单配置'
  )
ON CONFLICT (key) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 4. 默认数据字典：8 类单位类型 + 16 类标准行业及同义词 (DEC-14)
-- ------------------------------------------------------------------------------
INSERT INTO dictionary_items (dict_type, code, label, synonyms_json, sort_order, is_active) VALUES
  -- 8 类单位类型
  ('UNIT_TYPE', 'ENTERPRISE',            '工商企业',       '["企业", "公司", "有限公司", "有限责任公司", "股份有限公司", "民营企业", "国有企业"]'::jsonb, 10, TRUE),
  ('UNIT_TYPE', 'FINANCIAL_INSTITUTION', '金融机构',       '["银行", "支行", "分行", "证券", "保险", "基金", "信托", "投资机构"]'::jsonb,             20, TRUE),
  ('UNIT_TYPE', 'LAW_FIRM',              '律师事务所',     '["律所", "法律事务所"]'::jsonb,                                                           30, TRUE),
  ('UNIT_TYPE', 'NOTARY_OFFICE',         '公证机构',       '["公证处", "公证事务所"]'::jsonb,                                                         40, TRUE),
  ('UNIT_TYPE', 'MEDICAL_INSTITUTION',   '医疗机构',       '["医院", "诊所", "门诊部", "卫生院", "医疗中心"]'::jsonb,                                 50, TRUE),
  ('UNIT_TYPE', 'EDUCATION_TRAINING',    '学校与培训机构', '["学校", "学院", "大学", "中学", "小学", "幼儿园", "培训机构", "培训学校", "教育机构"]'::jsonb, 60, TRUE),
  ('UNIT_TYPE', 'SOCIAL_ORGANIZATION',   '社会组织',       '["协会", "商会", "基金会", "学会", "联合会", "民办非企业"]'::jsonb,                       70, TRUE),
  ('UNIT_TYPE', 'OTHER',                 '其他',           '["其他机构", "其它"]'::jsonb,                                                             80, TRUE),

  -- 16 类标准行业（含常用同义词）
  ('INDUSTRY', 'MANUFACTURING',            '制造业',           '["制造", "工业制造", "机械制造", "装备制造", "加工制造", "工厂"]'::jsonb,                         10,  TRUE),
  ('INDUSTRY', 'CONSTRUCTION_REAL_ESTATE', '建筑与房地产',     '["建筑", "建筑业", "工程建设", "装饰装修", "房地产", "地产", "物业管理", "物业"]'::jsonb,       20,  TRUE),
  ('INDUSTRY', 'WHOLESALE_RETAIL',         '批发零售与贸易',   '["贸易", "商贸", "批发", "零售", "进出口", "国际贸易", "外贸", "百货", "电商", "电子商务"]'::jsonb, 30,  TRUE),
  ('INDUSTRY', 'LOGISTICS_TRANSPORT',      '物流与交通运输',   '["物流", "货运", "仓储", "运输", "交通运输", "供应链", "快递"]'::jsonb,                         40,  TRUE),
  ('INDUSTRY', 'CATERING_HOSPITALITY',     '餐饮住宿',         '["餐饮", "餐饮业", "饭店", "酒楼", "酒店", "宾馆", "民宿", "食品餐饮"]'::jsonb,                 50,  TRUE),
  ('INDUSTRY', 'FOOD_AGRICULTURE',         '农林牧渔与食品',   '["农业", "农产品", "农牧", "食品", "食品加工", "酒业", "枸杞", "特产", "宁夏特产"]'::jsonb,     60,  TRUE),
  ('INDUSTRY', 'IT_SOFTWARE',              '信息技术与软件',   '["互联网", "软件", "信息技术", "IT", "科技", "信息科技", "人工智能", "大数据", "通信"]'::jsonb, 70,  TRUE),
  ('INDUSTRY', 'FINANCE_SERVICE',          '金融服务',         '["金融", "银行", "证券", "保险", "投资", "基金", "保理", "融资租赁"]'::jsonb,                   80,  TRUE),
  ('INDUSTRY', 'LEGAL_SERVICE',            '法律服务',         '["法律", "律所", "律师", "法务", "公证"]'::jsonb,                                                 90,  TRUE),
  ('INDUSTRY', 'MEDICAL_HEALTH',           '医疗健康',         '["医疗", "医药", "大健康", "医院", "健康管理", "器械", "医疗器械", "生物医药"]'::jsonb,         100, TRUE),
  ('INDUSTRY', 'EDUCATION_TRAINING',       '教育培训',         '["教育", "培训", "职教", "职业培训", "学校"]'::jsonb,                                             110, TRUE),
  ('INDUSTRY', 'CULTURE_MEDIA_TOURISM',    '文化传媒与旅游',   '["文化", "传媒", "广告", "影视", "旅游", "文旅", "会展", "设计"]'::jsonb,                       120, TRUE),
  ('INDUSTRY', 'ENERGY_CHEMICAL_ENV',      '能源化工与环保',   '["能源", "新能源", "化工", "煤炭", "石油", "电力", "环保", "节能环保", "新材料"]'::jsonb,       130, TRUE),
  ('INDUSTRY', 'BUSINESS_CONSULTING',      '商务与专业服务',   '["咨询", "管理咨询", "财税", "会计", "审计", "人力资源", "中介服务", "商务服务"]'::jsonb,       140, TRUE),
  ('INDUSTRY', 'AUTO_EQUIPMENT',           '汽车与机电设备',   '["汽车", "汽贸", "汽修", "机电", "设备销售", "五金机电"]'::jsonb,                               150, TRUE),
  ('INDUSTRY', 'OTHER',                    '其他行业',         '["其他", "其它", "综合"]'::jsonb,                                                                 160, TRUE)
ON CONFLICT (dict_type, code) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 5. 2025 / 2026 / 2027 三个年度默认会费规则 (DEC-10)
--    标准（单位分）：5000000 / 3000000 / 1000000 / 1000000 / 300000 / 100000
-- ------------------------------------------------------------------------------
INSERT INTO dues_rule_sets (year, version, due_date, reminder_lead_days, is_active, change_reason) VALUES
  (2025, 1, DATE '2025-03-25', 30, TRUE, '系统预置 2025 年度默认会费标准（DEC-10）'),
  (2026, 1, DATE '2026-03-25', 30, TRUE, '系统预置 2026 年度默认会费标准（DEC-10）'),
  (2027, 1, DATE '2027-03-25', 30, TRUE, '系统预置 2027 年度默认会费标准（DEC-10）')
ON CONFLICT (year, version) DO NOTHING;

INSERT INTO dues_rule_items (rule_set_id, title_code, annual_amount_fen)
SELECT rs.id, tiers.title_code, tiers.annual_amount_fen
FROM dues_rule_sets rs
CROSS JOIN (
  VALUES
    ('PRESIDENT',           5000000::BIGINT),
    ('EXEC_VICE_PRESIDENT', 3000000::BIGINT),
    ('VICE_PRESIDENT',      1000000::BIGINT),
    ('SECRETARY_GENERAL',   1000000::BIGINT),
    ('COUNCIL_MEMBER',       300000::BIGINT),
    ('MEMBER',               100000::BIGINT)
) AS tiers(title_code, annual_amount_fen)
WHERE rs.year IN (2025, 2026, 2027)
  AND rs.version = 1
ON CONFLICT (rule_set_id, title_code) DO NOTHING;
