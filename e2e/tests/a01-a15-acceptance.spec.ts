import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const A01_FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'a01-sample-members.xlsx');

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const E2E_API_PORT = Number(process.env.E2E_API_PORT ?? '13011');
const E2E_API_BASE = `http://127.0.0.1:${E2E_API_PORT}`;
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };

interface PageHealthGuard {
  pageErrors: string[];
  serverErrors: string[];
  assertHealthy: () => void;
}

function attachPageHealthGuard(page: Page): PageHealthGuard {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.request().method()} ${res.url()} -> ${res.status()}`);
    }
  });

  return {
    pageErrors,
    serverErrors,
    assertHealthy() {
      expect(pageErrors, `Unexpected uncaught pageerror(s): ${pageErrors.join('; ')}`).toEqual([]);
      expect(serverErrors, `Unexpected 5xx response(s): ${serverErrors.join('; ')}`).toEqual([]);
    },
  };
}

async function assertNoRawUuidVisible(page: Page): Promise<void> {
  const text = await page.locator('body').innerText();
  expect(
    RAW_UUID_RE.test(text),
    `Expected no raw UUID rendered in visible business UI, matched: ${text.match(RAW_UUID_RE)?.[0] ?? ''}`,
  ).toBe(false);
}

async function assertZeroHorizontalOverflow(page: Page): Promise<void> {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowPx).toBeLessThanOrEqual(0);
}

async function loginThroughForm(
  page: Page,
  username: string,
  password: string = DEMO_PASSWORD,
): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('登录密码').fill(password);
  await page.getByRole('button', { name: '登录系统' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function getAssessmentByMemberName(
  page: Page,
  year: number,
  memberName: string,
): Promise<{
  id: string;
  memberId: string;
  primaryOrgNameSnapshot: string;
  expectedAmountFen: number | null;
  paidAmountFen: number;
  status: string;
}> {
  const result = await page.evaluate(
    async ({ y, name }) => {
      const res = await fetch(
        `/api/v1/dues/assessments?year=${y}&q=${encodeURIComponent(name)}&pageSize=50`,
        { credentials: 'include' },
      );
      if (!res.ok) {
        throw new Error(`GET assessments failed: ${res.status}`);
      }
      const body = (await res.json()) as {
        data: {
          items: Array<{
            id: string;
            memberId: string;
            memberName: string;
            primaryOrgNameSnapshot: string;
            expectedAmountFen: number | null;
            paidAmountFen: number;
            status: string;
          }>;
        };
      };
      return body.data.items.find((i) => i.memberName === name) ?? null;
    },
    { y: year, name: memberName },
  );
  if (!result) {
    throw new Error(`Assessment not found for year=${year}, member="${memberName}"`);
  }
  return result;
}

test.describe.serial('M1 Full Black-Box Acceptance Suite (A01–A15)', () => {
  test('A01: 导入 47 行脱敏测试名单（含手机号屏蔽、非企业/同义行业、错误行、重复与同名裁决及指纹防重）', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);
      await assertNoRawUuidVisible(page);

      await page.getByRole('link', { name: '名单导入' }).click();
      await expect(page).toHaveURL(/\/imports$/);
      await assertNoRawUuidVisible(page);

      // 1. 上传落盘的 47 行 A01 脱敏测试样本
      await page.locator('#import-xlsx-input').setInputFiles(A01_FIXTURE_PATH);
      await page.getByRole('button', { name: '上传并预检' }).click();

      // 2. 敏感列「手机号」必须自动忽略并明确告警，页面绝无任何虚构手机号
      const warningBanner = page.getByTestId('sensitive-warning-banner');
      await expect(warningBanner).toBeVisible();
      await expect(warningBanner).toContainText('以下列已忽略，请脱敏后再上传：手机号');
      const bodyText = await page.locator('body').innerText();
      expect(bodyText).not.toMatch(/13800008\d{3}/);

      // 3. 未裁决完前不可确认导入
      const confirmBtn = page.getByRole('button', { name: '确认导入' });
      await expect(confirmBtn).toBeDisabled();

      // 4. 验证错误行分类（缺单位名称行 + 副秘书长错误行）
      await page.getByRole('tab', { name: /错误行/ }).click();
      await expect(page.locator('body')).toContainText('鲍缺单位（示例）');
      await expect(page.locator('body')).toContainText('史副秘（示例）');
      await expect(page.locator('body')).toContainText('副秘书长');

      // 5. 切回待裁决行，逐条裁决全部 4 条（Row 44 重复跳过、Row 45 归属 Row 2 单位、Row 46 新建单位、Row 47 同名选是同一人挂关联单位）
      await page.getByRole('tab', { name: /待裁决/ }).click();
      await page.getByLabel('第 44 行裁决').selectOption('SKIP');
      await page.getByLabel('第 45 行裁决').selectOption('USE_EXISTING_ORG|ROW|2');
      await page.getByLabel('第 46 行裁决').selectOption('CREATE_NEW_ORG');
      await page.getByLabel('第 47 行裁决').selectOption('ATTACH_AS_AFFILIATED_ORG|ROW|2');

      await page.getByRole('button', { name: /保存裁决/ }).click();
      await expect(page.getByRole('status')).toContainText('全部待裁决行已保存');

      // 6. 确认导入并核验汇总统计（40 新建会员 + 1 关联单位 + 1 跳过 + 2 错误跳过）
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();

      const summary = page.getByTestId('confirm-result-summary');
      await expect(summary).toBeVisible();
      await expect(summary).toContainText('新建会员 40 名');
      await expect(summary).toContainText('挂接关联单位 1 家');
      await expect(summary).toContainText('跳过 1 行');
      await expect(summary).toContainText('错误跳过 2 行');
      await assertNoRawUuidVisible(page);

      // 7. 查错误行原始非敏感信息（且不含手机号）
      await page.getByRole('button', { name: '查看原始行' }).first().click();
      const modal = page.getByRole('dialog');
      await expect(modal).toBeVisible();
      await modal.getByRole('button', { name: /错误行 \(2\)/ }).click();
      await expect(modal).toContainText('A01缺单位名称错误行（示例）');
      await expect(modal).toContainText('A01副秘书长错误行（示例）');
      expect(await modal.innerText()).not.toMatch(/13800008\d{3}/);
      await modal.getByRole('button', { name: '关闭弹窗' }).click();

      // 8. 同一份文件再次上传，必须被 SHA-256 指纹阻止重复入库
      await page.locator('#import-xlsx-input').setInputFiles(A01_FIXTURE_PATH);
      await page.getByRole('button', { name: '上传并预检' }).click();
      await expect(page.getByRole('alert').first()).toContainText('检测到重复文件，已拦截重复导入');
      await expect(page.getByRole('button', { name: '查看该历史导入批次' })).toBeVisible();

      // 9. 核验「卢瀚文（示例）」仅建 1 个会籍并挂 1 家关联单位
      await page.goto('/members');
      const searchBox = page.getByPlaceholder(/搜索/);
      await searchBox.fill('卢瀚文（示例）');
      await searchBox.press('Enter');
      await expect(page.locator('tbody tr')).toHaveCount(1);
      await expect(page.locator('tbody tr').first()).toContainText('另有 1 家关联单位');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A02: 批量生成 2026 年度应缴（6 档标准一致、秘书长=副会长、无职务待定、关联单位不重复、幂等重跑不变）', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      await page.goto('/dues');
      await expect(page.getByRole('heading', { name: '会费台账', level: 1 })).toBeVisible();

      // 1. 触发批量生成 2026 年度应缴
      await page.getByRole('button', { name: '批量生成年度应缴' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '2026 年' }).click();
      await dialog.getByRole('button', { name: '确认生成' }).click();

      const banner = page.getByTestId('generate-result-banner');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('2026 年度会费应缴批量生成完成');
      await expect(banner).not.toContainText('本次新建 0 条');

      // 2. 校验各档位标准金额（会长 50,000 / 常务副会长 30,000 / 副会长 10,000 / 秘书长 10,000 / 理事 3,000 / 会员 1,000 / 无职务 待定）
      const checkExpected = async (name: string, expectedFen: number | null) => {
        const a = await getAssessmentByMemberName(page, 2026, name);
        expect(a.expectedAmountFen).toBe(expectedFen);
        if (expectedFen === null) {
          expect(a.status).toBe('TBD');
        }
      };
      await checkExpected('卢瀚文（示例）', 5_000_000); // 会长（且挂 1 家关联单位，仅 1 条应缴）
      await checkExpected('姜海峰（示例）', 3_000_000); // 常务副会长
      await checkExpected('严清风（示例）', 1_000_000); // 副会长
      await checkExpected('殷婉清（示例）', 1_000_000); // 秘书长 = 副会长
      await checkExpected('莫承志（示例）', 300_000); // 理事
      await checkExpected('孔令轩（示例）', 100_000); // 会员
      await checkExpected('华宇轩（示例）', null); // 无在任职务 -> 待定

      // 核验「卢瀚文（示例）」2026 年度仅 1 条应缴（关联单位「股权投资有限公司」绝不单独生成）
      const luCount = await page.evaluate(async () => {
        const res = await fetch(
          `/api/v1/dues/assessments?year=2026&q=${encodeURIComponent('卢瀚文（示例）')}&pageSize=50`,
          { credentials: 'include' },
        );
        const body = (await res.json()) as { data: { total: number; items: Array<{ primaryOrgNameSnapshot: string }> } };
        return body.data;
      });
      expect(luCount.total).toBe(1);
      expect(luCount.items[0]!.primaryOrgNameSnapshot).toBe('天津渤星（示例）电子科技有限公司');

      // 3. 重复执行 2026 批量生成，结果完全不变（本次新建 0 条）
      await page.getByRole('button', { name: '批量生成年度应缴' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: '2026 年' }).click();
      await dialog.getByRole('button', { name: '确认生成' }).click();
      await expect(banner).toContainText('本次新建 0 条');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A03: 先登记过期承诺缴费（工作台 P1 承诺日已过）→ 再登记拒绝沟通覆盖旧承诺转 P3 逾期未缴 + 时间线同步', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      const target = await getAssessmentByMemberName(page, 2026, '孔令轩（示例）');

      await page.goto('/workbench');
      await expect(page.getByTestId('wb-kpi-action')).toBeVisible();
      await page.getByLabel('切换工作台年度').selectOption('2026');

      const card = page.getByTestId(`wb-action-card-${target.id}`);
      await expect(card).toBeVisible();
      await expect(card).toHaveAttribute('data-reason-code', 'OVERDUE_UNPAID');

      // 1. 先登记过期「承诺缴费」
      await card.getByRole('button', { name: '登记沟通' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel(/沟通日期/).fill('2026-04-01');
      await dialog.getByLabel(/沟通方式/).selectOption('PHONE');
      await dialog.getByLabel(/对方答复类型/).selectOption('PROMISED_PAY');
      await dialog.getByLabel(/承诺缴费日期/).fill('2026-04-10');
      await dialog.getByLabel(/沟通内容/).fill('A03 首次电话催缴，承诺 2026-04-10 付款（示例）');
      await dialog.getByRole('button', { name: '保存沟通记录' }).click();

      await expect(card).toHaveAttribute('data-reason-code', 'PROMISE_OVERDUE');
      await expect(card.getByTestId('reminder-priority-badge')).toContainText('P1 · 承诺日已过');

      // 2. 同日再登记「拒绝」沟通 -> 覆盖旧承诺，恢复 P3 逾期未缴
      await card.getByRole('button', { name: '登记沟通' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(/沟通日期/).fill('2026-04-01');
      await dialog.getByLabel(/沟通方式/).selectOption('WECHAT');
      await dialog.getByLabel(/对方答复类型/).selectOption('REFUSED');
      await dialog.getByLabel(/沟通内容/).fill('A03 二次确认对方明确拒绝缴纳（示例）');
      await dialog.getByRole('button', { name: '保存沟通记录' }).click();

      await expect(card).toHaveAttribute('data-reason-code', 'OVERDUE_UNPAID');
      await expect(card.getByTestId('reminder-priority-badge')).toContainText('P3 · 逾期未缴');

      // 3. 验证会费详情页与会员详情时间线均可见两条沟通
      await page.goto(`/dues/assessments/${target.id}`);
      const commSection = page.getByTestId('assessment-communications-section');
      await expect(commSection).toContainText('A03 首次电话催缴，承诺 2026-04-10 付款（示例）');
      await expect(commSection).toContainText('A03 二次确认对方明确拒绝缴纳（示例）');
      await assertNoRawUuidVisible(page);

      await page.goto(`/members/${target.memberId}`);
      await expect(page.locator('body')).toContainText('A03 首次电话催缴，承诺 2026-04-10 付款（示例）');
      await expect(page.locator('body')).toContainText('A03 二次确认对方明确拒绝缴纳（示例）');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A04: 财务分两次收款 + 第二次模拟网络重发同 Idempotency-Key 仅入账一次 → 缴清后自动移出工作台并全局同步', async ({
    browser,
  }) => {
    const chairCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const financeCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const chairPage = await chairCtx.newPage();
    const financePage = await financeCtx.newPage();
    const chairGuard = attachPageHealthGuard(chairPage);
    const financeGuard = attachPageHealthGuard(financePage);

    try {
      await loginThroughForm(chairPage, 'chair_demo');
      const target = await getAssessmentByMemberName(chairPage, 2026, '严子墨（示例）');

      // 确认缴清前该记录在理事长工作台 2026 待催缴提醒中
      await chairPage.goto('/workbench');
      await chairPage.getByLabel('切换工作台年度').selectOption('2026');
      await expect(chairPage.getByTestId(`wb-action-card-${target.id}`)).toBeVisible();

      // 财务登录并进入该应缴详情页
      await loginThroughForm(financePage, 'finance_demo');
      await financePage.goto(`/dues/assessments/${target.id}`);
      await expect(financePage.getByText('天津渤星（示例）光电材料有限公司').first()).toBeVisible();
      await assertNoRawUuidVisible(financePage);

      // 第 1 次界面登记收款 ¥400.00
      await financePage.getByRole('button', { name: '登记收款' }).click();
      const dialog = financePage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('400');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-A04-001');
      await dialog.getByLabel(/付款人/).fill('渤星光电财务户（示例）');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();
      await expect(financePage.getByTestId('summary-paid-amount')).toHaveText('¥400.00');

      // 第 2 次模拟网络重发/双击：携带相同 Idempotency-Key 同时发送两次 ¥600.00 收款请求
      const replayRes = await financePage.evaluate(async (assessmentId) => {
        const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
        const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
        const idemKey = crypto.randomUUID();
        const payload = JSON.stringify({
          amountFen: 60_000,
          paidAt: '2026-04-12',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-A04-002',
          payerName: '渤星光电财务户（示例）',
          remark: 'A04 第二笔尾款防重发验证（示例）',
        });

        const sendOnce = () =>
          fetch(`/api/v1/dues/assessments/${assessmentId}/payments`, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': csrf,
              'Idempotency-Key': idemKey,
            },
            body: payload,
          });

        // 首次提交成功后再重发一次同 Key，模拟弱网超时客户端重试
        const r1 = await sendOnce();
        const b1 = (await r1.json()) as { data?: { payment?: { id?: string } } };
        const r2 = await sendOnce();
        const b2 = (await r2.json()) as { data?: { payment?: { id?: string } } };
        return {
          s1: r1.status,
          s2: r2.status,
          replayed2: r2.headers.get('idempotency-replayed'),
          id1: b1.data?.payment?.id,
          id2: b2.data?.payment?.id,
        };
      }, target.id);

      expect(replayRes.s1).toBe(201);
      expect(replayRes.s2).toBe(201);
      expect(replayRes.replayed2).toBe('true');
      expect(replayRes.id1).toBeTruthy();
      expect(replayRes.id1).toBe(replayRes.id2);

      // 刷新确认仅记一笔 600 元，累计 ¥1,000.00 已缴清
      await financePage.reload();
      await expect(financePage.getByTestId('summary-paid-amount')).toHaveText('¥1,000.00');
      await expect(financePage.getByTestId('assessment-status-badge')).toHaveText('已缴清');
      await expect(financePage.getByTestId('payment-row-active')).toHaveCount(2);

      // 理事长工作台刷新：已自动移出待催缴提醒清单；会员时间线可见收款金额
      await chairPage.reload();
      await chairPage.getByLabel('切换工作台年度').selectOption('2026');
      await expect(chairPage.getByTestId(`wb-action-card-${target.id}`)).toHaveCount(0);

      await chairPage.goto(`/members/${target.memberId}`);
      await expect(chairPage.locator('body')).toContainText('600.00');
      await assertNoRawUuidVisible(chairPage);

      chairGuard.assertHealthy();
      financeGuard.assertHealthy();
    } finally {
      await chairCtx.close();
      await financeCtx.close();
    }
  });

  test('A05: 财务对已缴清记录再登记收款默认拦截 → 勾选确认超额并填原因保存变为「超额」且审计完整留痕', async ({
    browser,
  }) => {
    const chairCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const financeCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const chairPage = await chairCtx.newPage();
    const financePage = await financeCtx.newPage();
    const chairGuard = attachPageHealthGuard(chairPage);
    const financeGuard = attachPageHealthGuard(financePage);

    try {
      await loginThroughForm(chairPage, 'chair_demo');
      const target = await getAssessmentByMemberName(chairPage, 2026, '严子墨（示例）');

      await loginThroughForm(financePage, 'finance_demo');
      await financePage.goto(`/dues/assessments/${target.id}`);
      await expect(financePage.getByTestId('assessment-status-badge')).toHaveText('已缴清');

      // 1. 尝试对已缴清记录再登记 200 元 -> 必须被 409 默认拦截
      await financePage.getByRole('button', { name: '登记收款' }).click();
      const dialog = financePage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('200');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-A05-OVERPAY');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();

      const overpayBox = dialog.getByTestId('payment-overpay-confirmation-box');
      await expect(overpayBox).toBeVisible();

      // 2. 勾选确认超额并填写原因后保存成功
      await overpayBox.getByRole('checkbox').check();
      await overpayBox.getByLabel(/超额原因说明/).fill('A05 企业多汇 200 元确认超额入账待退款（示例）');
      await dialog.getByRole('button', { name: '确认并登记收款' }).click();

      await expect(financePage.getByTestId('assessment-status-badge')).toHaveText('超额');
      await expect(financePage.getByTestId('summary-paid-amount')).toHaveText('¥1,200.00');

      // 3. 理事长在变更审计页验证完整审计记录（含展开快照零 UUID 断言，T9 m-06）
      await chairPage.goto('/admin/audit-logs');
      await expect(chairPage.getByRole('heading', { name: '系统变更审计', level: 1 })).toBeVisible();
      await expect(chairPage.locator('table').getByText('登记会费收款').first()).toBeVisible();
      await chairPage.getByRole('button', { name: '展开' }).first().click();
      await expect(chairPage.getByText('变更后快照（已脱敏）')).toBeVisible();
      await assertNoRawUuidVisible(chairPage);

      chairGuard.assertHealthy();
      financeGuard.assertHealthy();
    } finally {
      await chairCtx.close();
      await financeCtx.close();
    }
  });

  test('A06: 财务禁止作废/查手机/查沟通/看统计 + 导出 2026 台账严格不含姓名、手机号、备注与沟通', async ({
    browser,
  }) => {
    const chairCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const financeCtx = await browser.newContext({
      viewport: DESKTOP_VIEWPORT,
      acceptDownloads: true,
    });
    const chairPage = await chairCtx.newPage();
    const financePage = await financeCtx.newPage();
    const chairGuard = attachPageHealthGuard(chairPage);
    const financeGuard = attachPageHealthGuard(financePage);

    try {
      await loginThroughForm(chairPage, 'chair_demo');
      const target = await getAssessmentByMemberName(chairPage, 2026, '严子墨（示例）');
      const paymentId = await chairPage.evaluate(async (id) => {
        const res = await fetch(`/api/v1/dues/assessments/${id}`, { credentials: 'include' });
        const body = (await res.json()) as { data: { payments: Array<{ id: string }> } };
        return body.data.payments[0]!.id;
      }, target.id);

      await loginThroughForm(financePage, 'finance_demo');
      await expect(financePage).toHaveURL(/\/dues$/);

      // 1. 界面无会员名册/统计/工作台/审计入口，访问 /stats 自动重定向回 /dues
      await expect(financePage.getByRole('link', { name: '会员名册' })).toHaveCount(0);
      await expect(financePage.getByRole('link', { name: '统计概览' })).toHaveCount(0);
      await expect(financePage.getByRole('link', { name: '理事长工作台' })).toHaveCount(0);
      await expect(financePage.getByRole('link', { name: '变更审计' })).toHaveCount(0);
      await financePage.goto('/stats');
      await expect(financePage).toHaveURL(/\/dues$/);

      // 2. 详情页绝无「作废收款」按钮与会员姓名
      await financePage.goto(`/dues/assessments/${target.id}`);
      await expect(financePage.getByRole('button', { name: '作废收款' })).toHaveCount(0);
      await expect(financePage.getByText('严子墨（示例）')).toHaveCount(0);

      // 3. 服务端直接调用 4 项越权接口全部返回 403
      const forbiddenStatuses = await financePage.evaluate(
        async ({ assessmentId, payId }) => {
          const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
          const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
          const [voidRes, membersRes, commRes, statsRes, auditRes] = await Promise.all([
            fetch(`/api/v1/dues/payments/${payId}/void`, {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
              body: JSON.stringify({ voidReason: '财务越权尝试作废' }),
            }),
            fetch('/api/v1/members', { credentials: 'include' }),
            fetch(`/api/v1/dues/assessments/${assessmentId}/communications`, {
              credentials: 'include',
            }),
            fetch('/api/v1/stats/overview?year=2026', { credentials: 'include' }),
            fetch('/api/v1/audit-logs', { credentials: 'include' }),
          ]);
          return {
            voidStatus: voidRes.status,
            membersStatus: membersRes.status,
            commStatus: commRes.status,
            statsStatus: statsRes.status,
            auditStatus: auditRes.status,
          };
        },
        { assessmentId: target.id, payId: paymentId },
      );
      expect(forbiddenStatuses).toEqual({
        voidStatus: 403,
        membersStatus: 403,
        commStatus: 403,
        statsStatus: 403,
        auditStatus: 403,
      });

      // 4. 财务导出 2026 台账 .xlsx，校验严格不含会员姓名、手机号、备注、沟通记录
      await financePage.goto('/dues');
      await financePage.getByLabel('筛选会费年度').selectOption('2026');
      const [download] = await Promise.all([
        financePage.waitForEvent('download'),
        financePage.getByRole('button', { name: '导出 Excel' }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(
        /^天津市宁夏商会_2026年度会费台账_\d{8}\.xlsx$/,
      );
      const buf = await readFile((await download.path())!);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
      const sheet1Headers = (wb.worksheets[0]!.getRow(1).values as Array<unknown>)
        .slice(1)
        .map(String);
      expect(sheet1Headers).not.toContain('会员姓名');
      expect(sheet1Headers).not.toContain('手机号');
      expect(sheet1Headers).not.toContain('备注');

      let allExportText = '';
      for (const ws of wb.worksheets) {
        ws.eachRow((row) => {
          row.eachCell((cell) => {
            allExportText += `|${String(cell.value ?? '')}`;
          });
        });
      }
      expect(allExportText).toContain('天津渤星（示例）光电材料有限公司');
      expect(allExportText).not.toContain('严子墨（示例）');
      expect(allExportText).not.toContain('卢瀚文（示例）');
      expect(allExportText).not.toContain('A03 首次电话催缴');
      expect(allExportText).not.toMatch(/1380000\d{4}/);

      chairGuard.assertHealthy();
      financeGuard.assertHealthy();
    } finally {
      await chairCtx.close();
      await financeCtx.close();
    }
  });

  test('A07: 会长全局只读、无手机号、所有写与导出被 403 拒绝、统计数字可下钻明细', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'president_demo');
      await expect(page).toHaveURL(/\/stats$/);
      await expect(page.getByTestId('title-ratio-card')).toBeVisible();
      await assertNoRawUuidVisible(page);

      // 1. 禁止进入工作台与审计页
      await page.goto('/workbench');
      await expect(page).toHaveURL(/\/stats$/);
      await page.goto('/admin/audit-logs');
      await expect(page).toHaveURL(/\/stats$/);

      // 2. 服务端全部写与导出接口返回 403
      const statuses = await page.evaluate(async () => {
        const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
        const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
        const [createMember, genDues, exportDues, auditLogs] = await Promise.all([
          fetch('/api/v1/members', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({ personName: '会长越权写', primaryOrgName: '越权公司' }),
          }),
          fetch('/api/v1/dues/years/2026/generate', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({}),
          }),
          fetch('/api/v1/dues/export?year=2026', { credentials: 'include' }),
          fetch('/api/v1/audit-logs', { credentials: 'include' }),
        ]);
        return {
          createMember: createMember.status,
          genDues: genDues.status,
          exportDues: exportDues.status,
          auditLogs: auditLogs.status,
        };
      });
      expect(statuses).toEqual({
        createMember: 403,
        genDues: 403,
        exportDues: 403,
        auditLogs: 403,
      });

      // 3. 统计数字下钻至会员名册与会费台账，校验只读且零手机号
      await page.getByLabel('选择统计年度').selectOption('2026');
      await page.getByTestId('stats-drill-members-all').click();
      await expect(page).toHaveURL(/\/members/);
      await expect(page.getByRole('button', { name: '新增会员' })).toHaveCount(0);
      const membersText = await page.locator('body').innerText();
      expect(membersText).not.toContain('手机号');
      expect(membersText).not.toMatch(/13[89]0000\d{4}/);
      await assertNoRawUuidVisible(page);

      // 检查接口 JSON 绝无 phone 字段
      const rawMembersJson = await page.evaluate(async () => {
        const res = await fetch('/api/v1/members?pageSize=20', { credentials: 'include' });
        return res.text();
      });
      expect(rawMembersJson).not.toContain('"phone"');

      // 返回统计页下钻至 2026 逾期会费台账
      await page.goto('/stats');
      await page.getByLabel('选择统计年度').selectOption('2026');
      await page.getByTestId('stats-drill-dues-status-OVERDUE').click();
      await expect(page).toHaveURL(/\/dues\?year=2026&status=OVERDUE/);
      await expect(page.getByRole('button', { name: '导出 Excel' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '批量生成年度应缴' })).toHaveCount(0);
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A08: 理事长停用自己被拒绝；停用财务后财务已登录会话立即失效下线（结束后恢复财务启用）', async ({
    browser,
  }) => {
    const chairCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const financeCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const chairPage = await chairCtx.newPage();
    const financePage = await financeCtx.newPage();
    const chairGuard = attachPageHealthGuard(chairPage);
    const financeGuard = attachPageHealthGuard(financePage);

    try {
      await loginThroughForm(financePage, 'finance_demo');
      await expect(financePage).toHaveURL(/\/dues$/);

      await loginThroughForm(chairPage, 'chair_demo');
      await chairPage.goto('/admin/users');
      await assertNoRawUuidVisible(chairPage);

      // 1. S-01 + A08: 当前登录管理员行「停用」按钮前置禁用；通过编辑弹窗尝试停用自己仍被后端 400 拒绝
      const chairRow = chairPage.getByTestId('user-row-chair_demo');
      const chairDisableBtn = chairRow.getByRole('button', { name: '停用' });
      await expect(chairDisableBtn).toBeDisabled();
      await expect(chairDisableBtn).toHaveAttribute('title', '不可停用当前登录的管理员账号');
      await chairRow.getByRole('button', { name: '编辑' }).click();
      await chairPage.getByLabel('账号状态').selectOption('DISABLED');
      await chairPage.getByRole('button', { name: '保存修改' }).click();
      await expect(chairPage.getByRole('dialog').getByText('禁止停用当前登录的管理员账号')).toBeVisible();
      await chairPage.getByRole('dialog').getByRole('button', { name: '取消' }).click();

      // 2. 停用财务账号 -> 财务已登录会话立即 401 失效
      const financeRow = chairPage.getByTestId('user-row-finance_demo');
      await financeRow.getByRole('button', { name: '停用' }).click();
      await chairPage.getByRole('button', { name: '确认停用' }).click();
      await expect(financeRow.getByText('已停用')).toBeVisible();

      const financeMeStatus = await financePage.evaluate(async () => {
        const res = await fetch('/api/v1/auth/me', { credentials: 'include' });
        return res.status;
      });
      expect(financeMeStatus).toBe(401);

      await financePage.reload();
      await expect(financePage).toHaveURL(/\/login/);

      // 3. 恢复启用财务账号（无残留污染）
      await financeRow.getByRole('button', { name: '启用' }).click();
      await expect(financeRow.getByText('正常')).toBeVisible();

      chairGuard.assertHealthy();
      financeGuard.assertHealthy();
    } finally {
      try {
        const enableBtn = chairPage
          .getByTestId('user-row-finance_demo')
          .getByRole('button', { name: '启用' });
        if (await enableBtn.isVisible().catch(() => false)) {
          await enableBtn.click();
          await expect(
            chairPage.getByTestId('user-row-finance_demo').getByText('正常'),
          ).toBeVisible();
        }
      } catch {
        // Ignore cleanup failure if chair session was not active
      }
      await chairCtx.close();
      await financeCtx.close();
    }
  });

  test('A09: 标记待核实后不计入年度应收/未收/逾期、单独进工作台待核实清单且禁止登记收款', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      const target = await getAssessmentByMemberName(page, 2026, '戚明哲（示例）');
      expect(target.expectedAmountFen).toBe(100_000);
      expect(target.status).toBe('OVERDUE');

      const fetchStats2026 = () =>
        page.evaluate(async () => {
          const res = await fetch('/api/v1/stats/overview?year=2026', { credentials: 'include' });
          const body = (await res.json()) as {
            data: {
              duesSummary: {
                receivableFen: number;
                unpaidFen: number;
                overdueFen: number;
                pendingVerifyCount: number;
              };
            };
          };
          return body.data.duesSummary;
        });

      const beforeStats = await fetchStats2026();

      // 1. 界面标记为待核实
      await page.goto(`/dues/assessments/${target.id}`);
      await page.getByRole('button', { name: '标记待核实' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/标记待核实原因/).fill('A09 历史票据缺失待财务复核（示例）');
      await dialog.getByRole('button', { name: '确认标记待核实' }).click();
      await expect(page.getByTestId('assessment-status-badge')).toHaveText('待核实');

      // 2. 验证统计汇总精准剔除应收/未收/逾期 1,000 元，待核实数 +1
      const afterStats = await fetchStats2026();
      expect(afterStats.receivableFen).toBe(beforeStats.receivableFen - 100_000);
      expect(afterStats.unpaidFen).toBe(beforeStats.unpaidFen - 100_000);
      expect(afterStats.overdueFen).toBe(beforeStats.overdueFen - 100_000);
      expect(afterStats.pendingVerifyCount).toBe(beforeStats.pendingVerifyCount + 1);

      // 3. 工作台仅出现在待核实清单、不在待催缴提醒中
      await page.goto('/workbench');
      await page.getByLabel('切换工作台年度').selectOption('2026');
      await expect(page.getByTestId(`wb-action-card-${target.id}`)).toHaveCount(0);
      await page.getByRole('tab', { name: /待核实清单/ }).click();
      await expect(page.getByTestId(`wb-pending-card-${target.id}`)).toBeVisible();

      // 4. 尝试对其登记收款被服务端 409 PAYMENT_BLOCKED_BY_STATUS 拦截
      const blockedRes = await page.evaluate(async (assessmentId) => {
        const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
        const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
        const res = await fetch(`/api/v1/dues/assessments/${assessmentId}/payments`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            amountFen: 50_000,
            paidAt: '2026-04-15',
            paymentMethod: 'BANK_TRANSFER',
          }),
        });
        const body = (await res.json()) as { error?: { code?: string } };
        return { status: res.status, code: body.error?.code };
      }, target.id);
      expect(blockedRes).toEqual({ status: 409, code: 'PAYMENT_BLOCKED_BY_STATUS' });

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A10: 390×844 手机视口打开工作台、会员详情与会费详情并完成沟通登记，全程零横向溢出且按钮完整可点', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: MOBILE_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      const target = await getAssessmentByMemberName(page, 2026, '谢云帆（示例）');

      // 1. 手机端工作台零横向溢出
      await page.goto('/workbench');
      await expect(page.getByTestId('wb-kpi-action')).toBeVisible();
      await page.getByLabel('切换工作台年度').selectOption('2026');
      const card = page.getByTestId(`wb-action-card-${target.id}`);
      await expect(card).toBeVisible();
      await assertZeroHorizontalOverflow(page);
      await assertNoRawUuidVisible(page);

      // 2. 跳转会员详情页零横向溢出
      await card.getByRole('link', { name: '会员档案' }).click();
      await expect(page).toHaveURL(new RegExp(`/members/${target.memberId}$`));
      await expect(page.getByRole('heading', { name: '谢云帆（示例）', exact: true })).toBeVisible();
      await assertZeroHorizontalOverflow(page);
      await assertNoRawUuidVisible(page);

      // 3. 在会员详情点击登记沟通，校验弹窗提交按钮完整在 390×844 视口内且顺利提交
      const commBtn = page.getByTestId(`member-dues-comm-btn-${target.id}`);
      await commBtn.scrollIntoViewIfNeeded();
      await commBtn.click();

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel(/沟通方式/).selectOption('PHONE');
      await dialog.getByLabel(/对方答复类型/).selectOption('NO_REPLY');
      await dialog.getByLabel(/沟通内容/).fill('A10 390px 手机视口电话回访沟通（示例）');

      const saveBtn = dialog.getByRole('button', { name: '保存沟通记录' });
      await saveBtn.scrollIntoViewIfNeeded();
      await expect(saveBtn).toBeVisible();
      const box = await saveBtn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(MOBILE_VIEWPORT.height);

      await saveBtn.click();
      await expect(page.getByRole('status')).toContainText('已登记催缴沟通');
      await expect(page.getByText('A10 390px 手机视口电话回访沟通（示例）')).toBeVisible();
      await assertZeroHorizontalOverflow(page);

      // 4. 顺带检查手机端会费详情页零横向溢出
      await page.goto(`/dues/assessments/${target.id}`);
      await expect(page.getByTestId('assessment-status-badge')).toBeVisible();
      await assertZeroHorizontalOverflow(page);
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A11: 双窗口并发对同一 1,000 元应缴各登记 600 元（合计超额）→ 严格仅 1 笔成功、另 1 笔 409 超额拦截', async ({
    browser,
  }) => {
    const chairCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const financeCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const chairPage = await chairCtx.newPage();
    const financePage = await financeCtx.newPage();
    const chairGuard = attachPageHealthGuard(chairPage);
    const financeGuard = attachPageHealthGuard(financePage);

    try {
      await loginThroughForm(chairPage, 'chair_demo');
      await loginThroughForm(financePage, 'finance_demo');

      const target = await getAssessmentByMemberName(chairPage, 2026, '邹德辉（示例）');
      expect(target.expectedAmountFen).toBe(100_000);
      expect(target.paidAmountFen).toBe(0);

      const postConcurrentPayment = (page: Page, voucherNo: string) =>
        page.evaluate(
          async ({ assessmentId, voucher }) => {
            const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
            const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
            const res = await fetch(`/api/v1/dues/assessments/${assessmentId}/payments`, {
              method: 'POST',
              credentials: 'include',
              headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': csrf,
                'Idempotency-Key': crypto.randomUUID(),
              },
              body: JSON.stringify({
                amountFen: 60_000,
                paidAt: '2026-04-16',
                paymentMethod: 'BANK_TRANSFER',
                voucherNo: voucher,
                payerName: '并发汇款测试户（示例）',
              }),
            });
            const body = (await res.json()) as { error?: { code?: string } };
            return { status: res.status, code: body.error?.code ?? null };
          },
          { assessmentId: target.id, voucher: voucherNo },
        );

      const [resA, resB] = await Promise.all([
        postConcurrentPayment(chairPage, 'PZ-A11-CONC-A'),
        postConcurrentPayment(financePage, 'PZ-A11-CONC-B'),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
      const conflictRes = resA.status === 409 ? resA : resB;
      expect(conflictRes.code).toBe('OVERPAY_CONFIRMATION_REQUIRED');

      // 最终页面核验仅 1 笔有效收款，实收精准 ¥600.00
      await chairPage.goto(`/dues/assessments/${target.id}`);
      await expect(chairPage.getByTestId('summary-paid-amount')).toHaveText('¥600.00');
      await expect(chairPage.getByTestId('payment-row-active')).toHaveCount(1);

      chairGuard.assertHealthy();
      financeGuard.assertHealthy();
    } finally {
      await chairCtx.close();
      await financeCtx.close();
    }
  });

  test('A12: 理事长作废收款后原凭证号重录成功；跨会员共用凭证号触发拆分提示并确认后保存', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      const targetA = await getAssessmentByMemberName(page, 2026, '喻振宇（示例）');
      const targetB = await getAssessmentByMemberName(page, 2026, '柏天赐（示例）');

      // 1. 登记一笔 300 元收款（凭证 PZ-A12-001）后作废
      await page.goto(`/dues/assessments/${targetA.id}`);
      await page.getByRole('button', { name: '登记收款' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('300');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-A12-001');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();
      await expect(page.getByTestId('summary-paid-amount')).toHaveText('¥300.00');

      const activeRow = page
        .getByTestId('payment-row-active')
        .filter({ hasText: 'PZ-A12-001' });
      await activeRow.getByRole('button', { name: '作废收款' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(/作废原因/).fill('A12 金额误录作废释放凭证号（示例）');
      await dialog.getByRole('button', { name: '确认作废' }).click();

      await expect(page.getByTestId('summary-paid-amount')).toHaveText('¥0.00');
      await expect(
        page.getByTestId('payment-row-voided').filter({ hasText: 'PZ-A12-001' }),
      ).toBeVisible();

      // 2. 用释放后的原凭证号 PZ-A12-001 重录 400 元成功
      await page.getByRole('button', { name: '登记收款' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('400');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-A12-001');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();
      await expect(page.getByTestId('summary-paid-amount')).toHaveText('¥400.00');

      // 3. 在另一会员应缴上复用同一凭证号 PZ-A12-001 -> 展示已用记录列表，勾选确认拆分后保存
      await page.goto(`/dues/assessments/${targetB.id}`);
      await page.getByRole('button', { name: '登记收款' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('500');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-A12-001');
      await dialog.getByLabel(/付款人/).fill('集团代缴拆分账户（示例）');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();

      const splitBox = dialog.getByTestId('payment-voucher-split-confirmation-box');
      await expect(splitBox).toBeVisible();
      await expect(splitBox).toContainText('天津渤星（示例）食品冷链有限公司');
      await splitBox.getByRole('checkbox').check();
      await dialog.getByRole('button', { name: '确认并登记收款' }).click();

      await expect(page.getByTestId('summary-paid-amount')).toHaveText('¥500.00');
      await expect(page.getByTestId('payment-row-active').first()).toContainText('拆分凭证');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A13: 其他副会长登录仅展示「暂无可用模块，请联系理事长开通」，全部业务页面与 API 被拒绝', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'vp_demo');
      await expect(page).toHaveURL(/\/no-access$/);
      await expect(page.getByText('暂无可用模块，请联系理事长开通')).toBeVisible();
      await assertNoRawUuidVisible(page);

      for (const route of ['/workbench', '/members', '/dues', '/stats', '/imports', '/admin/users']) {
        await page.goto(route);
        await expect(page).toHaveURL(/\/no-access$/);
      }

      const apiStatuses = await page.evaluate(async () => {
        const endpoints = [
          '/api/v1/workbench/reminders',
          '/api/v1/members',
          '/api/v1/dues/assessments',
          '/api/v1/stats/overview',
          '/api/v1/imports/members',
          '/api/v1/admin/users',
          '/api/v1/audit-logs',
        ];
        const results: number[] = [];
        for (const ep of endpoints) {
          const res = await fetch(ep, { credentials: 'include' });
          results.push(res.status);
        }
        return results;
      });
      expect(apiStatuses).toEqual([403, 403, 403, 403, 403, 403, 403]);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A14: 连续输错 5 次密码锁定账号 15 分钟（第 6 次拒绝）+ 同 IP 高频试探触发 429 限流保护', async ({
    browser,
    request,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      // 1. 先由理事长创建一个专属 A14 测试账号，避免锁住其他 6 个演示账号
      await loginThroughForm(page, 'chair_demo');
      const a14User = 'a14_lock_demo';
      const a14Pass = 'ChamberA14#2026';
      await page.evaluate(
        async ({ username, password }) => {
          const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
          const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
          const res = await fetch('/api/v1/admin/users', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({
              username,
              displayName: 'A14锁定测试（示例）',
              roleCode: 'VICE_PRESIDENT',
              password,
            }),
          });
          if (!res.ok && res.status !== 409) {
            throw new Error(`Create a14 user failed: ${res.status}`);
          }
        },
        { username: a14User, password: a14Pass },
      );

      // 2. 连续输错 6 次（前 4 次 401，第 5 次锁定 423，第 6 次连正确密码也被 423 锁定拒绝）
      const lockIp = '198.51.100.13';
      const lockStatuses: number[] = [];
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const res = await request.post(`${E2E_API_BASE}/api/v1/auth/login`, {
          headers: { 'X-Forwarded-For': lockIp },
          data: { username: a14User, password: `WrongPass#${attempt}2026` },
        });
        lockStatuses.push(res.status());
      }
      expect(lockStatuses).toEqual([401, 401, 401, 401, 423]);

      const sixthRes = await request.post(`${E2E_API_BASE}/api/v1/auth/login`, {
        headers: { 'X-Forwarded-For': lockIp },
        data: { username: a14User, password: a14Pass },
      });
      expect(sixthRes.status()).toBe(423);
      const sixthBody = (await sixthRes.json()) as { error: { code: string; message: string } };
      expect(sixthBody.error.code).toBe('ACCOUNT_LOCKED');
      expect(sixthBody.error.message).toContain('15 分钟');

      // 3. 同一来源 IP（198.51.100.14）高频尝试登录多个不同账号 -> 触发 429 RATE_LIMITED + Retry-After
      const rateLimitIp = '198.51.100.14';
      let hit429 = false;
      let retryAfterHeader: string | undefined;
      for (let i = 1; i <= 50; i += 1) {
        const res = await request.post(`${E2E_API_BASE}/api/v1/auth/login`, {
          headers: { 'X-Forwarded-For': rateLimitIp },
          data: { username: `probe_user_${i}`, password: 'WrongPassword#2026' },
        });
        if (res.status() === 429) {
          hit429 = true;
          retryAfterHeader = res.headers()['retry-after'];
          const body = (await res.json()) as { error: { code: string } };
          expect(body.error.code).toBe('RATE_LIMITED');
          break;
        }
        expect(res.status()).toBe(401);
      }
      expect(hit429).toBe(true);
      expect(Number(retryAfterHeader)).toBeGreaterThan(0);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('A15: 模拟外部跨站 Origin 与缺失/错误 CSRF Token 发起写请求被 403 CSRF_INVALID 拦截', async ({
    browser,
    request,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);

      const cookies = await context.cookies();
      const sessionCookie = cookies.find((c) => c.name === 'chamber_session');
      const csrfCookie = cookies.find((c) => c.name === 'chamber_csrf');
      expect(sessionCookie?.value).toBeTruthy();
      expect(csrfCookie?.value).toBeTruthy();

      const cookieHeader = `chamber_session=${sessionCookie!.value}; chamber_csrf=${csrfCookie!.value}`;
      const allowedOrigin = new URL(page.url()).origin;
      const dirtyName = 'A15跨站伪造会员（示例）';

      // 1. 携带正确 CSRF Token 但来自外部恶意 Origin -> 403 CSRF_INVALID
      const evilOriginRes = await request.post(`${E2E_API_BASE}/api/v1/members`, {
        headers: {
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfCookie!.value,
          Origin: 'https://evil-cross-site.example',
        },
        data: { personName: dirtyName, primaryOrgName: '恶意跨站公司（示例）' },
      });
      expect(evilOriginRes.status()).toBe(403);
      expect(((await evilOriginRes.json()) as { error: { code: string } }).error.code).toBe(
        'CSRF_INVALID',
      );

      // 2. 同源但缺失 X-CSRF-Token -> 403 CSRF_INVALID
      const missingTokenRes = await request.post(`${E2E_API_BASE}/api/v1/members`, {
        headers: {
          Cookie: cookieHeader,
          Origin: allowedOrigin,
        },
        data: { personName: dirtyName, primaryOrgName: '缺失令牌公司（示例）' },
      });
      expect(missingTokenRes.status()).toBe(403);
      expect(((await missingTokenRes.json()) as { error: { code: string } }).error.code).toBe(
        'CSRF_INVALID',
      );

      // 3. 同源但错误 X-CSRF-Token -> 403 CSRF_INVALID
      const wrongTokenRes = await request.post(`${E2E_API_BASE}/api/v1/members`, {
        headers: {
          Cookie: cookieHeader,
          'X-CSRF-Token': 'forged-csrf-token-000000000000',
          Origin: allowedOrigin,
        },
        data: { personName: dirtyName, primaryOrgName: '错误令牌公司（示例）' },
      });
      expect(wrongTokenRes.status()).toBe(403);
      expect(((await wrongTokenRes.json()) as { error: { code: string } }).error.code).toBe(
        'CSRF_INVALID',
      );

      // 4. 验证数据库未写入任何伪造会员
      const searchTotal = await page.evaluate(async (name) => {
        const res = await fetch(`/api/v1/members?q=${encodeURIComponent(name)}`, {
          credentials: 'include',
        });
        const body = (await res.json()) as { data: { total: number } };
        return body.data.total;
      }, dirtyName);
      expect(searchTotal).toBe(0);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });

  test('T9 m-06 回归: 审计日志筛选「会员档案」并展开变更详情后，页面严禁出现原始 UUID', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    const page = await context.newPage();
    const guard = attachPageHealthGuard(page);

    try {
      await loginThroughForm(page, 'chair_demo');

      // 新建一名虚构会员确保产生含 primaryOrgId UUID 的 MEMBER 审计记录
      const createStatus = await page.evaluate(async () => {
        const csrfMatch = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
        const csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]!) : '';
        const res = await fetch('/api/v1/members', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({
            personName: '审计零编号（示例）',
            primaryOrgName: '天津审计零编号有限公司（示例）',
          }),
        });
        return res.status;
      });
      expect(createStatus).toBe(201);

      await page.goto('/admin/audit-logs');
      await page.getByLabel('对象类型').selectOption('MEMBER');
      await page.getByRole('button', { name: '筛选', exact: true }).click();
      await expect(page.locator('table').getByText('新建会员档案').first()).toBeVisible();

      await page.getByRole('button', { name: '展开' }).first().click();
      await expect(page.getByText('变更后快照（已脱敏）')).toBeVisible();
      await expect(page.locator('pre').last()).toContainText('天津审计零编号有限公司（示例）');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await context.close();
    }
  });
});
