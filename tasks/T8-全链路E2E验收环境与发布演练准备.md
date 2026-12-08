# T8 — 全链路 E2E（A01–A15）、独立验收环境与发布演练准备（M1 收官）

- **里程碑**：M1（会员与会费闭环收官，直达 Gate 2 → 卡点 2 独立 Claude 终验）
- **前置依赖**：`T0` – `T7` 全部通过 Gate 2
- **对应 Spec**：[01-架构与技术选型.md](../specs/01-架构与技术选型.md)、[02-第一期功能规格与接口契约.md](../specs/02-第一期功能规格与接口契约.md)（六）、[开发流程与验收规范.md](../docs/开发流程与验收规范.md)（阶段 4 & 5）
- **覆盖业务验收**：**A01–A15 全量端到端自动化验收 + 独立验收环境交付**

---

## 一、目标范围

1. **全虚构脱敏测试数据集与样本生成器（严守数据安全红线）**：
   - `scripts/seed-acceptance.ts`：向验收库灌入全虚构测试数据（全部名称标明“（示例）”字样，手机号仅用 `1380000xxxx` 虚构号段），包含 6 个角色演示账号（理事长、秘书长、财务、会长、常务副会长、其他副会长）及涵盖正常/退会/无职务/关联单位/不同会费状态的典型样本；
   - `scripts/generate-a01-fixture.ts`：生成约 47 行供 **A01** 自动化测试与独立 Claude 黑盒手工走查使用的脱敏测试 `.xlsx` 文件（存入 `fixtures/a01-sample-members.xlsx`，完整包含行业空白、同义行业、银行/律所非企业、缺单位名行、含“副秘书长”错误行、空行、文件内重复行、疑似重复单位行、同名不同单位行、以及一列虚构“手机号”）。
2. **Playwright 全量端到端测试套件（`e2e/`，T-L3）**：
   - 按 `A01` 至 `A15` 逐一编写独立可复跑的 Playwright E2E 用例（涵盖桌面 `1440×900` 与手机 `390×844` 双视口）；
   - 断言无未捕获控制台报错、无 5xx 响应、无业务页面展示原始 UUID、手机视口 `document.documentElement.scrollWidth <= window.innerWidth` 零横向溢出。
3. **与生产同构的独立验收环境 & 运维备份恢复脚本**：
   - `docker/Dockerfile`（多阶段构建前端静态包 + 后端运行包，纯宽松许可基础镜像）；
   - `docker/docker-compose.acceptance.yml`（Nginx 入口 `13100` + App + PostgreSQL 16 映射端口 `54332`，兼容 OrbStack 与标准 Docker Compose，设置 `APP_ENV=acceptance`、`AUTH_CAPTCHA_MODE=disabled` 供独立 Claude 终验；同步提供 `docker/docker-compose.prod.yml` 与 `.env.prod.example` 默认强制 `APP_ENV=production` + `AUTH_CAPTCHA_MODE=always`）；
   - `scripts/backup-prod.sh` 与 `scripts/restore-verify.sh`（OpenSSL AES-256-GCM 加密备份与空库恢复校验脚本，并在本地实跑一次完整备份→解密→恢复验证）。

## 二、明确不做

- 不将任何真实客户名单或生产密钥写入仓库；
- 不自行合并 `main` 分支，也不替代独立 Claude 编写 `reviews/final/` 报告。

## 三、TDD 与完成标准（Gate 2 → 卡点 2 就绪）

1. **T-L1 ~ T-L4 全量绿灯**：
   - `T-L1`：113 条 Golden Data 与领域单测 100% 通过，`python3 scripts/verify-golden-data.py` 复算 100% 一致；
   - `T-L2`：全部真实 PostgreSQL 集成测试（权限矩阵、字段隔离、并发防超收、幂等防重、凭证拆分/作废、审计触发器与脱敏、空库迁移、200×5 性能 <1s、图形验证码 `always` 模式）全部通过；
   - `T-L3`：Playwright `A01–A15` 全部通过（含 390px 视口断言）；
   - `T-L4`：lint、typecheck、build、license 扫描、secret 扫描、高危漏洞审计全项通过；
2. **独立验收环境拉起就绪**：
   - `docker/docker-compose.acceptance.yml` 启动成功，`http://localhost:13100` 健康检查与 6 角色登录验证通过，`fixtures/a01-sample-members.xlsx` 已就位，备份恢复演练脚本实跑通过；
   - 向用户输出简明交付摘要（访问地址、各角色虚构测试账号、测试样本路径、T-L1~T-L4 实测结果与遗留风险），停在**卡点 2**等待用户新开独立 Claude 会话终验。

---

## 执行记录（编码 Subagent，YYYY-MM-DD）
- 分支 / Commit：
- 改动概要：
- TDD 验证过程（Red → Green 关键记录）：
- 已验证（具体命令与实际结果）：
- 未验证项及原因：
- 涉及的默认口径编号：
- 共享契约 / 数据迁移 / 依赖变更说明：
- 发现但未处理的其他问题：

## 审核结论（Gemini 总控，YYYY-MM-DD）
- Diff 与红线检查：
- 独立复算 / 抽查结果：
- 结论：通过 / 退回返工（附问题清单）
