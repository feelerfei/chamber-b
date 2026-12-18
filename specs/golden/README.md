# 核心业务纯规则标准答案数据集（Golden Data）

本目录存放第一期核心领域纯规则的标准答案数据集（SSOT），由 **Gemini 总控** 在阶段 1 编制并经独立脚本 [verify-golden-data.py](../../scripts/verify-golden-data.py) 全量自检核对通过。

## 数据集清单

| 文件 | 覆盖规则 | 对应 PRD / Spec | 用例数 |
| --- | --- | --- | :---: |
| [dues-status.golden.json](dues-status.golden.json) | 会费状态 8 级优先级判定与日期/延期/金额边界 | PRD 4.6.1 | 20 |
| [dues-summary.golden.json](dues-summary.golden.json) | 年度汇总、分职务汇总、Half-Up 收缴率与两条财务恒等式 | PRD 4.6.2 / `DEC-16` | 8 |
| [workbench-reminders.golden.json](workbench-reminders.golden.json) | 理事长工作台 4 级提醒、待核实/待定分流、最新沟通覆盖与排序 | PRD 4.4.2 / A03 / A09 | 16 + 1 综合排序 |
| [title-ratio.golden.json](title-ratio.golden.json) | 职务 1/3 比例提示与正常会员基数口径 | PRD 4.6.4 / `DEC-04` | 10 |
| [org-dedup.golden.json](org-dedup.golden.json) | 单位名称清洗、去后缀、完全复用与疑似重复单位比对（含 4 字边界） | PRD 4.2.4 / A01 | 18 |
| [title-whitelist.golden.json](title-whitelist.golden.json) | 6 种标准职务严格白名单（排除副秘书长）与空白职务口径 | PRD 4.2.3 / `DEC-01` | 14 |
| [missing-info.golden.json](missing-info.golden.json) | 会员“信息待补” 7 项计数规则（含不符合不计待补） | PRD 4.1.7 | 10 |
| [excel-sanitize.golden.json](excel-sanitize.golden.json) | Excel 导出公式注入转义与导入敏感列表头屏蔽匹配 | PRD 4.2.2 / 4.6.3 / 6.3 | 16（10 公式 + 6 敏感列） |
| [ai-date-resolver.golden.json](ai-date-resolver.golden.json) | M2 口述沟通中文相对日期换算（ISO 周边界、闰年/平年月底、跨年、未来沟通日标记） | PRD 5.1 / Spec 05 F9 | 18 |
| [ai-guardrails.golden.json](ai-guardrails.golden.json) | M2 高危写意图 8 类拦截、数字无幻觉一致性校核与 DeepSeek 峰谷费用/日熔断 | PRD 5.1 / Spec 05 / `DEC-21` | 26（12 意图 + 8 数字 + 6 熔断） |

## 铁律（反作弊规范）

1. **编码 Subagent 严禁修改本目录内任何文件**。T-L1 领域单元测试必须直接加载本目录的 JSON 数据驱动断言，并达到 100% 通过。
2. 如怀疑某条标准答案有误，必须停止编码并在任务单中举证说明，由 Gemini 总控或用户裁决并同步更新 Spec 与独立复算脚本。
3. 本目录全部单位、人员与金额均为虚构测试数据，示例单位均标明“（示例）”字样，不含任何真实客户信息。
