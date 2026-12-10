# T4 — 会员名单 Excel 两步导入与敏感列脱敏（M1）

- **里程碑**：M1（会员与会费闭环）
- **前置依赖**：`T1`、`T3`
- **对应 Spec**：[02-第一期功能规格与接口契约.md](../specs/02-第一期功能规格与接口契约.md)（F3）、[03-数据模型与并发迁移设计.md](../specs/03-数据模型与并发迁移设计.md)（2.4）
- **涉及默认口径**：`DEC-01`, `DEC-14`
- **覆盖业务验收**：**A01（全场景）**

---

## 一、目标范围

1. **Excel 解析与预检后端（`apps/api`，基于 `exceljs`）**：
   - `POST /api/v1/imports/members/preview`（仅 `members:import`）：
     - 校验 `.xlsx` ≤ 10MB、ZIP 魔数 + OOXML 真实结构，拒绝假 `.xlsx`；
     - SHA-256 指纹查重：若已存在 `CONFIRMED` 同指纹批次，返回 `409 DUPLICATE_IMPORT_FILE` 及历史批次信息；
     - 读取首个工作表，支持可配置表头同义词；
     - **敏感列强制屏蔽**：匹配 `身份证/证件/手机/电话` 的列不读取、不落库、不入日志，仅返回被忽略表头清单与脱敏提醒文案；其余非敏感未识别列原样存 `raw_non_sensitive_json`；
     - 调用 `packages/domain` 完成 6 职务白名单校验、单位清洗与疑似重复比对（对比库内已有单位及批内前序行）、同名不同单位检测（`SUSPECTED_SAME_PERSON`）、文件内完全重复行检测（`INTRA_FILE_DUPLICATE`）、已有会籍拟更新比对（`EXISTING_MEMBER_UPDATE`）、行业同义词映射、空行跳过与错误行标注；
   - `GET /api/v1/imports/members` 与 `GET /api/v1/imports/members/:batchId`（仅 `members:import` 可查历史批次与原始非敏感行）；
   - `PATCH /api/v1/imports/members/:batchId/decisions`：保存全部人工裁决；
   - `POST /api/v1/imports/members/:batchId/confirm`：锁定批次 `FOR UPDATE`，存在任何未裁决行时返回 `422 UNRESOLVED_IMPORT_ROWS`；全裁决完毕后在**单事务**内一次性落库单位、会员、关联单位（选“是同一人”时只建一个会籍并挂关联单位）、职务、两项 `PENDING` 资格、时间线与审计日志；异常全回滚。
2. **Web 导入向导页（`apps/web` `/imports`）**：
   - 三步清晰交互：上传预检 → 敏感列醒目告警 + 分类筛选（全部/待裁决/错误行/可新建/拟更新）逐行人工裁决 → 未裁决完毕禁用确认按钮，完成后一键确认入库；
   - 历史导入批次列表与原始行回溯弹窗（可查每条错误行原始内容与原因）。

## 二、明确不做

- 不实现历史会费 Excel 导入（属 M3 需求池）；
- 绝不在导入任何环节读取或暂存身份证号/手机号单元格内容。

## 三、TDD 与完成标准（Gate 2）

1. **T-L2 真实持久化集成测试（完整覆盖 A01）**：
   - 构造约 47 行虚构脱敏 `.xlsx`（名称均带“（示例）”，同时含行业空白、同义行业、银行/律所非企业单位、缺单位名行、含“副秘书长”错误行、空行、文件内重复行、疑似重复单位行、同名不同单位行、以及一列“手机号”）；
   - 断言：预览分类 100% 精确；数据库 `import_rows` 与 `audit_logs` 中**完全不存在**手机号列任何值且预览提示含忽略列名；未裁决完调用 `/confirm` 返回 `422`；同名行选“是同一人”确认后只建 1 个会籍并挂 1 主 + 1 关联单位；确认后总数、职务分布、错误行原始行查询全部准确；
   - 同一文件重复上传返回 `409` 且不重复写入；
   - 财务、会长、常务副会长、其他副会长访问全部 `/imports/*` 接口均返回 `403`；
   - 事务原子性测试：模拟确认中途出错断言全部回滚。
2. **T-L3 冒烟与 T-L4 全绿**：Playwright 走通上传 → 敏感列提示 → 裁决 → 确认 → 复传拦截；T-L4 全项通过。

---

## 执行记录（编码 Subagent，2026-12-08）
- 分支 / Commit：`dev/m1`（基于 `09d5f6f` 开发，未提交，待总控审核后统一 commit）
- 改动概要：
  1. **共享契约（`packages/contracts`）**：新增 `src/imports.ts` 并在 `src/index.ts` 导出，定义导入批次状态、6 类行分类、6 类人工裁决动作、5 类落库结果枚举与中文标签，以及 `ImportBatchListItemDto`、`ImportBatchDetailDto`、`ImportRowDto`、`SaveImportDecisionsRequestSchema`（含 `USE_EXISTING_ORG` / `ATTACH_AS_AFFILIATED_ORG` 目标对象互斥校验）；新增单测 `test/t4-imports-contracts.test.ts`。
  2. **Excel 安全校验（`apps/api/src/security/file-validation.ts`）**：新增 `validateXlsxUpload(buffer, originalFilename)`、`MAX_IMPORT_XLSX_SIZE_BYTES (10MB)` 与 `MAX_IMPORT_DATA_ROWS (5000)`，严格校验 `.xlsx` 扩展名、大小上限、ZIP 魔数（`50 4B 03 04`）、ZIP 中央目录安全结构（含解压体积/条目数防 ZIP 炸弹上限）及 OOXML 核心条目（`[Content_Types].xml`、`xl/workbook.xml`），拒绝 CSV/普通 ZIP 改名假 `.xlsx`。
  3. **两步导入服务与路由（`apps/api/src/services/imports.service.ts`、`apps/api/src/routes/imports.routes.ts`、`apps/api/src/app.ts`）**：
     - 全量 5 个接口严格要求 `members:import`，写接口调用 `assertNonAiChannel` 且受全局 CSRF + Origin 双重校验保护；
     - `POST /api/v1/imports/members/preview`：SHA-256 指纹查重（命中已确认批次返 `409 DUPLICATE_IMPORT_FILE` 并附 `existingBatchId/filename/confirmedAt/confirmedByDisplayName`）；基于 `system_configs.import_sensitive_header_keywords` 与 `@chamber/domain.isSensitiveImportHeader` 屏蔽敏感列，数据行解析仅遍历非敏感列索引、绝不读取或暂存任何敏感单元格内容，返回 `ignoredSensitiveHeaders` 与脱敏文案；按 `import_header_synonyms` 与 `dictionary_items` 映射行业/单位类型（未命中保留 `rawIndustryText` 且 `industryCode = null`）；按 `parseMemberTitle`（遵循 `DEC-01` 可配置空白职务）与 `compareUnitNames` 完成 6 类行精确分类并持久化 `import_batches (PREVIEWED)`、`import_rows` 与脱敏审计日志 `MEMBERS_IMPORT_PREVIEWED`；
     - `GET /api/v1/imports/members`、`GET /api/v1/imports/members/:batchId`：支持历史批次列表与全量原始非敏感行/错误原因回溯；
     - `PATCH /api/v1/imports/members/:batchId/decisions`：按分类严格校验允许动作与目标候选（禁止对 `INTRA_FILE_DUPLICATE` 执行非 `SKIP` 裁决），更新 `import_rows` 与 `summary_json`；
     - `POST /api/v1/imports/members/:batchId/confirm`：单事务 `FOR UPDATE` 锁定批次与行，未全裁决返 `422 UNRESOLVED_IMPORT_ROWS`，复检 SHA-256 冲突（并由 `uq_import_confirmed_sha256` 物理兜底），按行号顺序一次性落库单位/会员/关联单位（选 `ATTACH_AS_AFFILIATED_ORG` 只建 1 个会籍并挂为关联单位）/在任职务/两项默认 `PENDING` 资格/时间线（`MEMBER_IMPORTED`）与不可篡改脱敏审计（`MEMBERS_IMPORT_CONFIRMED`）；任意异常整事务回滚。
  4. **Web 导入向导页（`apps/web`）**：新增 `src/pages/ImportsPage.tsx` 替换 `src/App.tsx` 中 `/imports` 占位页，并在 `src/lib/api-client.ts` 新增 `importsApi`、在 `src/lib/format.ts` 补齐导入审计动作与对象中文标签；支持三步向导、敏感列醒目告警横幅、统计卡片、5 分类筛选 Tab、逐行中文裁决下拉、未全裁决禁用「确认导入」、确认成功摘要与会员名册直达、历史批次列表与原始行/错误行回溯弹窗、以及重复文件冲突提示与历史直达。
  5. **依赖与许可合规**：经总控批准方案 A 后，安装 `exceljs@4.4.0`（`@chamber/api` 生产依赖 + `@chamber/e2e` 开发依赖），在 `pnpm-workspace.yaml`（pnpm v12 规范位置）配置 `overrides: { 'exceljs>unzipper': '^0.12.5' }` 彻底消除旧版 `binary/buffers/chainsaw`，并依据总控更新后的 `specs/01-架构与技术选型.md` 在 `scripts/check-licenses.mjs` 生产宽松白名单中增补 `Zlib`。
- TDD 验证过程（Red → Green 关键记录）：
  - **Red 阶段**：先编写 `packages/contracts/test/t4-imports-contracts.test.ts`、扩展 `apps/api/test/file-validation.unit.test.ts`（4 条 `.xlsx` 魔数与 OOXML 校验单测）及真实 PG 54331 集成测试 `apps/api/test/t4-imports.integration.test.ts`（覆盖 47 行混合 A01 全生命周期、假 `.xlsx` 与 5000 行上限、6 角色 RBAC + AI 通道隔离、中途故障事务回滚）；实跑确认 `file-validation.unit.test.ts` 新增 4 条全部失败（`validateXlsxUpload is not a function`），`t4-imports.integration.test.ts` 失败（缺少 `imports.service.js`）。
  - **Green 阶段**：先实现 `validateXlsxUpload` 使单测 12/12 全绿；再实现 `ImportsService` 与 `imports.routes.ts`，集成测试首次运行捕获 `AppError` 第 4 参数需包 `{ details }` 结构的契约偏差，修复后全部转绿，并追加第 5 条边界测试（`INTRA_FILE_DUPLICATE` 防绕过、`DEC-01` 配置切换、双预览批次确认竞争防重）；随后实现 `ImportsPage.tsx` 并编写 `e2e/tests/t4-imports-smoke.spec.ts` 走通全流程转绿。
- 已验证（具体命令与实际结果）：
  - `pnpm lint` → **PASS**（0 error，0 warning）
  - `pnpm typecheck` → **PASS**（5/5 workspace 包全部零错误）
  - `pnpm build` → **PASS**（`@chamber/domain`、`@chamber/contracts`、`@chamber/api`、`@chamber/web` 全部构建成功）
  - `pnpm check:licenses` → **PASS**（扫描 177 条生产依赖条目、440 个总安装包，零 `UNKNOWN` 与禁止许可：`MIT(151), ISC(14), BSD-3-Clause(6), Apache-2.0(2), BlueOak-1.0.0(1), (MIT OR GPL-3.0-or-later)(1), (MIT AND Zlib)(1), 0BSD(1)`）
  - `pnpm check:secrets` → **PASS**（扫描 154 个仓库文件，0 密钥/明文手机号泄露）
  - `pnpm test:unit` → **PASS**（16/16 测试文件，188/188 用例全部通过）
  - `pnpm test:integration` → **PASS**（4/4 测试文件，25/25 真实 PostgreSQL 54331 集成测试全部通过，含 T4 全部 5 组测试与 T0/T2/T3 全量回归）
  - `pnpm test:e2e` → **PASS**（5/5 Playwright 浏览器 E2E 测试全部通过，含新增 `t4-imports-smoke.spec.ts` 及 `t2`/`t3` 回归）
- 未验证项及原因：
  - 真实商会原始脱敏前 Excel 原件未在研发环境验证（严格遵守研发数据安全红线，待阶段 6 UAT 由商会经办人在生产/试用环境使用真实名单验证）；
  - 10MB 极限大文件 multipart 物理上传在浏览器端未实测（后端 10MB+1 字节拦截已在 `file-validation.unit.test.ts` 与 Fastify multipart `fileSize` 限制验证）。
- 涉及的默认口径编号：`DEC-01`（`system_configs.import_allow_blank_title`，默认 `true` 允许空白职务并已在集成测试中验证切换为 `false` 后的拦截行为）、`DEC-14`（`dictionary_items` 行业与单位类型及同义词映射，未命中保留 `raw_industry_text` 且 `industry_code = null`）。
- 共享契约 / 数据迁移 / 依赖变更说明：
  - 共享契约：新增 `packages/contracts/src/imports.ts`（向后兼容增量新增）；
  - 数据迁移：无新增迁移（完全复用 `0001_init_schema.sql` 中 `import_batches`/`import_rows` 与 `0002_seed_roles_and_defaults.sql` 既有种子配置）；
  - 依赖变更：`apps/api/package.json` 新增生产依赖 `exceljs@^4.4.0`，`e2e/package.json` 新增开发依赖 `exceljs@^4.4.0`，`pnpm-workspace.yaml` 新增 `overrides: { 'exceljs>unzipper': '^0.12.5' }`，`scripts/check-licenses.mjs` 增补 `Zlib`（均经总控审批且通过 `pnpm check:licenses`）。
- 发现但未处理的其他问题：
  - `e2e/tests/t2-auth-smoke.spec.ts` 在测试 A08 停用 `finance_demo` 账号后未恢复启用状态，而 `e2e/playwright.config.ts` 仅在全套 E2E 启动前执行一次 `globalSetup`，导致后续同一批次 E2E 用例无法继续使用 `finance_demo` 登录（本任务不越界修改 T2 用例，已在 `t4-imports-smoke.spec.ts` 中使用 `president_demo` 验证无权角色前端与接口拦截，同时在 `t4-imports.integration.test.ts` 中对 `FINANCE`/`PRESIDENT`/`EXEC_VICE_PRESIDENT`/`VICE_PRESIDENT` 四类无权角色全部 5 个端点完成 100% `403` 矩阵验证；建议在后续 T8 阶段统一让 A08 测试结束前恢复或隔离测试账号）；
  - `pnpm-workspace.yaml` 中配置 `overrides`（pnpm v12 已废弃 `package.json` 的 `pnpm.overrides` 字段），已在执行记录中如实说明。

## 审核结论（Gemini 总控，2026-12-08）
- Diff 与红线检查：
  - 核查 `apps/api/src/security/file-validation.ts`、`apps/api/src/services/imports.service.ts`、`apps/api/src/routes/imports.routes.ts`、`packages/contracts/src/imports.ts` 与 `pnpm-workspace.yaml`：
    - 敏感列屏蔽在表头解析阶段即剔除敏感列索引，数据行遍历仅读取 `nonSensitiveColumns`，确保手机号/身份证列内容绝不被读取、入库或进日志；
    - ZIP 魔数 + 中央目录防炸弹 + OOXML 核心条目校验严密；全量 5 端点强制 `members:import` + 写操作 `assertNonAiChannel` + 全局 CSRF 保护；
    - 单事务 `FOR UPDATE` 确认入库、未全裁决返 `422`、指纹防重 `409`（受 `uq_import_confirmed_sha256` 物理兜底）及中途异常整事务回滚均已落实；
    - 经总控 SDD 裁决更新 `specs/01` 后，`pnpm-workspace.yaml` 的 `overrides: { 'exceljs>unzipper': '^0.12.5' }` 彻底移除遗留 `binary/buffers/chainsaw`，全树 440 包零 `UNKNOWN` 与禁止许可；`docs/` 与 `specs/golden/` 零改动。
- 独立复算 / 抽查结果：
  - 总控独立全量重跑：`pnpm test:unit`（16 文件 188/188）、`pnpm test:integration`（真实 PG `54331`，4 文件 25/25，含 47 行 A01 全量用例与原子回滚）、`pnpm test:e2e`（Chromium 5/5，6.9s）、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm check:licenses`（177 生产条目全宽松许可）、`pnpm check:secrets`（154 文件），全项 exit 0。
- 结论：**通过**（准予提交至 `dev/m1` 并进入下一任务 T5；已登记 T2 E2E 停用 `finance_demo` 后未恢复的问题供 T6/T8 收口处理）
