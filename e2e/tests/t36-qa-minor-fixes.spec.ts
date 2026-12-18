import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const DESKTOP_1440 = { width: 1440, height: 900 };
const MOBILE_390 = { width: 390, height: 844 };

function getFutureIsoDate(daysAhead = 5): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function loginThroughForm(page: Page, username: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('登录密码').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: '登录系统' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function assertZeroHorizontalOverflow(page: Page, label: string): Promise<void> {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowPx, `Expected zero horizontal overflow on ${label}, got ${overflowPx}px`).toBeLessThanOrEqual(0);
}

async function assertButtonVisibleAndUnobstructed(
  page: Page,
  button: Locator,
  viewportHeight: number,
  label: string,
): Promise<void> {
  await expect(button, `${label} should be visible`).toBeVisible();
  const box = await button.boundingBox();
  expect(box, `${label} should have a boundingBox`).not.toBeNull();
  expect(box!.y, `${label} top should be inside viewport`).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, `${label} bottom should be inside viewport (${viewportHeight})`).toBeLessThanOrEqual(
    viewportHeight,
  );

  const hitOwnButton = await button.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return hit === el || (hit !== null && el.contains(hit));
  });
  expect(hitOwnButton, `${label} center point should not be obstructed by another element`).toBe(true);
}

test.describe.serial('T36 QA Minor Fixes E2E Regression (V03-01 & V03-03)', () => {
  type SavedStorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
  let chairStorageState: SavedStorageState | null = null;
  let seededActivityId = '';

  async function openChairPage(
    browser: Browser,
    viewport: { width: number; height: number } = DESKTOP_1440,
  ): Promise<{ ctx: BrowserContext; page: Page }> {
    const ctx = chairStorageState
      ? await browser.newContext({ viewport, storageState: chairStorageState })
      : await browser.newContext({ viewport });
    const page = await ctx.newPage();
    if (!chairStorageState) {
      await loginThroughForm(page, 'chair_demo');
      chairStorageState = await ctx.storageState();
    }
    return { ctx, page };
  }

  test.beforeAll(() => {
    execFileSync('pnpm', ['--filter', '@chamber/api', 'exec', 'tsx', 'src/db/seed-acceptance.ts'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        APP_ENV: 'test',
        DATABASE_URL: TEST_DATABASE_URL,
        TEST_DATABASE_URL,
        ACCEPTANCE_SEED_PASSWORD: DEMO_PASSWORD,
        DEV_SEED_PASSWORD: DEMO_PASSWORD,
      },
    });
  });

  test('V03-01: ActivityDetailPage sponsorship modal caps candidate dropdown height and keeps sticky footer unobstructed at 1440x900 & 390x844', async ({
    browser,
  }) => {
    const { ctx, page } = await openChairPage(browser, DESKTOP_1440);
    try {
      await page.goto('/activities');
      // 优先选取带有已登记赞助记录的活动，便于同时覆盖作废弹窗空原因校验
      const actRes = await page.evaluate(async () => {
        const res = await fetch('/api/v1/activities?pageSize=10', { credentials: 'include' });
        return (await res.json()) as {
          data: { items: Array<{ id: string; title: string }> };
        };
      });
      expect(actRes.data.items.length).toBeGreaterThan(0);
      seededActivityId =
        actRes.data.items.find((a) => a.title.includes('春季交流会'))?.id ??
        actRes.data.items[0]!.id;

      await page.goto(`/activities/${seededActivityId}`);
      await page.getByRole('button', { name: '登记本场赞助' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();

      // 搜索「示例」展开多条赞助单位候选项
      await dialog.getByPlaceholder('搜索会员单位...').fill('示例');
      const candidatesList = dialog.getByTestId('sp-org-candidates-list');
      await expect(candidatesList).toBeVisible();
      const candidateButtons = candidatesList.locator('button');
      expect(await candidateButtons.count()).toBeGreaterThanOrEqual(4);

      // 校验候选列表限高 + overflow-y: auto/scroll
      const listStyle = await candidatesList.evaluate((el) => {
        const cs = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return { overflowY: cs.overflowY, height: rect.height };
      });
      expect(['auto', 'scroll']).toContain(listStyle.overflowY);
      expect(listStyle.height).toBeLessThanOrEqual(170);

      // 校验 1440x900 下底部「取消」「确认登记」按钮完整落入视口且不被遮挡
      const cancelBtn = dialog.getByRole('button', { name: '取消' });
      const submitBtn = dialog.getByRole('button', { name: '确认登记' });
      await assertButtonVisibleAndUnobstructed(page, cancelBtn, DESKTOP_1440.height, 'Desktop 取消按钮');
      await assertButtonVisibleAndUnobstructed(page, submitBtn, DESKTOP_1440.height, 'Desktop 确认登记按钮');

      // 点击「取消」验证实际可点击关闭弹窗
      await cancelBtn.click();
      await expect(dialog).toBeHidden();
    } finally {
      await ctx.close();
    }

    // 移动端 390x844 零横向溢出 + 底部按钮完整落入视口
    const mobile = await openChairPage(browser, MOBILE_390);
    try {
      await mobile.page.goto(`/activities/${seededActivityId}`);
      await mobile.page.getByRole('button', { name: '登记本场赞助' }).click();
      const dialog = mobile.page.getByRole('dialog');
      await expect(dialog).toBeVisible();

      await dialog.getByPlaceholder('搜索会员单位...').fill('示例');
      const candidatesList = dialog.getByTestId('sp-org-candidates-list');
      await expect(candidatesList).toBeVisible();

      await assertZeroHorizontalOverflow(mobile.page, 'ActivityDetailPage 390x844 sponsorship modal');
      await assertButtonVisibleAndUnobstructed(
        mobile.page,
        dialog.getByRole('button', { name: '确认登记' }),
        MOBILE_390.height,
        'Mobile 确认登记按钮',
      );
    } finally {
      await mobile.ctx.close();
    }
  });

  test('V03-03: All 5 M3-A pages render explicit Chinese role="alert" banners with zero invalid write requests on modal form errors', async ({
    browser,
  }) => {
    const { ctx, page } = await openChairPage(browser, DESKTOP_1440);
    const futureDate = getFutureIsoDate(5);
    const writeRequests: string[] = [];

    page.on('request', (req) => {
      const m = req.method();
      if ((m === 'POST' || m === 'PUT' || m === 'PATCH') && req.url().includes('/api/v1/')) {
        writeRequests.push(`${m} ${new URL(req.url()).pathname}`);
      }
    });

    try {
      // 1. /admin/roles: 保存权限空原因
      await page.goto('/admin/roles');
      await page.getByRole('button', { name: /其他副会长/ }).click();
      // 勾选一项非锁定权限（统计概览）
      const statsCheckbox = page.locator('label', { hasText: '统计概览' }).locator('input[type="checkbox"]').first();
      await statsCheckbox.click();
      await page.getByRole('button', { name: '保存权限配置' }).click();
      const roleDialog = page.getByRole('dialog');
      await expect(roleDialog).toBeVisible();
      writeRequests.length = 0;
      await roleDialog.getByRole('button', { name: '确认保存并生效' }).click();
      await expect(roleDialog.getByRole('alert')).toContainText('权限变更原因');
      expect(writeRequests).toEqual([]);
      await roleDialog.getByRole('button', { name: '取消' }).click();

      // 2. /activities: 新建活动 endDate < startDate + 宣传外链 javascript:alert(1)
      await page.goto('/activities');
      await page.getByRole('button', { name: '新建活动' }).click();
      const actDialog = page.getByRole('dialog');
      await expect(actDialog).toBeVisible();
      await actDialog.locator('input[type="text"]').first().fill('T36日期校验测试活动（示例）');
      const actDates = actDialog.locator('input[type="date"]');
      await actDates.nth(0).fill('2026-08-20');
      await actDates.nth(1).fill('2026-08-10');
      writeRequests.length = 0;
      await actDialog.getByRole('button', { name: '保存活动' }).click();
      await expect(actDialog.getByRole('alert')).toContainText('结束日期不能早于开始日期');
      expect(writeRequests).toEqual([]);
      await actDialog.getByRole('button', { name: '取消' }).click();

      await page.getByRole('tab', { name: '宣传报道' }).click();
      await page.getByRole('button', { name: '登记报道/报送' }).click();
      const pubDialog = page.getByRole('dialog');
      await expect(pubDialog).toBeVisible();
      await pubDialog.locator('label', { hasText: '报道/报送标题' }).locator('input').fill('T36外链校验（示例）');
      await pubDialog.locator('label', { hasText: '发布平台或报送接收单位' }).locator('input').fill('商会公众号');
      await pubDialog.locator('label', { hasText: '原文链接' }).locator('input').fill('javascript:alert(1)');
      writeRequests.length = 0;
      await pubDialog.getByRole('button', { name: '确认登记' }).click();
      await expect(pubDialog.getByRole('alert')).toContainText('http:// 或 https://');
      expect(writeRequests).toEqual([]);
      await pubDialog.getByRole('button', { name: '取消' }).click();

      // 3. /activities/:id: 委派代表空姓名 + 未来到账日 + 作废赞助空原因
      await page.goto(`/activities/${seededActivityId}`);
      await page.getByRole('button', { name: '登记报名 / 出席' }).click();
      const attDialog = page.getByRole('dialog');
      await expect(attDialog).toBeVisible();
      await attDialog.getByPlaceholder('输入会员姓名或单位名搜索...').fill('示例');
      await attDialog.getByTestId('att-member-candidates-list').locator('button').first().click();
      await attDialog.getByRole('button', { name: '委派代表' }).click();
      writeRequests.length = 0;
      await attDialog.getByRole('button', { name: '保存登记' }).click();
      await expect(attDialog.getByRole('alert')).toContainText('实际出席人姓名');
      expect(writeRequests).toEqual([]);
      await attDialog.getByRole('button', { name: '取消' }).click();

      await page.getByRole('button', { name: '登记本场赞助' }).click();
      const spDialog = page.getByRole('dialog');
      await expect(spDialog).toBeVisible();
      await spDialog.getByPlaceholder('或输入外部赞助单位名称').fill('T36外部测试单位（示例）');
      await spDialog.locator('label', { hasText: '资金赞助金额' }).locator('input').fill('1000');
      await spDialog.locator('label', { hasText: '状态' }).locator('select').selectOption('RECEIVED');
      await spDialog.locator('label', { hasText: '到账日期' }).locator('input').fill(futureDate);
      writeRequests.length = 0;
      await spDialog.getByRole('button', { name: '确认登记' }).click();
      await expect(spDialog.getByRole('alert')).toContainText('不能晚于今天');
      expect(writeRequests).toEqual([]);
      await spDialog.getByRole('button', { name: '取消' }).click();

      const voidBtn = page.getByRole('button', { name: '作废' }).first();
      if ((await voidBtn.count()) > 0) {
        await voidBtn.click();
        const voidDialog = page.getByRole('dialog');
        await expect(voidDialog).toBeVisible();
        writeRequests.length = 0;
        await voidDialog.getByRole('button', { name: '确认作废' }).click();
        await expect(voidDialog.getByRole('alert')).toContainText('作废原因');
        expect(writeRequests).toEqual([]);
        await voidDialog.getByRole('button', { name: '取消' }).click();
      }

      // 4. /services: 来访未来日期 + 诉求状态变更空原因 + 服务成果填金额未填口径
      await page.goto('/services');
      await page.getByRole('button', { name: '登记来访接待' }).click();
      const visitDialog = page.getByRole('dialog');
      await expect(visitDialog).toBeVisible();
      await visitDialog.locator('label', { hasText: '来访日期' }).locator('input').fill(futureDate);
      await visitDialog.locator('label', { hasText: '服务对象类别' }).locator('select').selectOption('NON_MEMBER');
      await visitDialog.locator('label', { hasText: '非会员企业名称' }).locator('input').fill('T36来访单位（示例）');
      await visitDialog.locator('label', { hasText: '来访人姓名' }).locator('input').fill('张测试（示例）');
      await visitDialog.locator('label', { hasText: '来访事由' }).locator('textarea').fill('测试未来日期校验');
      writeRequests.length = 0;
      await visitDialog.getByRole('button', { name: '确认登记' }).click();
      await expect(visitDialog.getByRole('alert')).toContainText('来访日期不能晚于今天');
      expect(writeRequests).toEqual([]);
      await visitDialog.getByRole('button', { name: '取消' }).click();

      await page.getByRole('tab', { name: /诉求跟进/ }).click();
      await page.getByRole('button', { name: /详情|跟进/ }).first().click();
      const reqDetailDialog = page.getByRole('dialog');
      await expect(reqDetailDialog).toBeVisible();
      const statusSelect = reqDetailDialog.locator('label', { hasText: '变更为目标状态' }).locator('select');
      await expect(statusSelect).toBeVisible();
      const optionValues = await statusSelect.locator('option').evaluateAll((opts) =>
        opts.map((o) => (o as HTMLOptionElement).value),
      );
      const targetRequiringReason = ['ON_HOLD', 'TRANSFERRED', 'CLOSED', 'IN_PROGRESS'].find((v) =>
        optionValues.includes(v),
      );
      expect(targetRequiringReason).toBeTruthy();
      await statusSelect.selectOption(targetRequiringReason!);
      writeRequests.length = 0;
      await reqDetailDialog.getByRole('button', { name: '保存流转与记录' }).click();
      await expect(reqDetailDialog.getByRole('alert')).toContainText('必须填写明确原因');
      expect(writeRequests).toEqual([]);
      await reqDetailDialog.getByRole('button', { name: '关闭', exact: true }).click();

      await page.getByRole('tab', { name: /服务成果/ }).click();
      await page.getByRole('button', { name: '登记服务成果' }).click();
      const outcomeDialog = page.getByRole('dialog');
      await expect(outcomeDialog).toBeVisible();
      await outcomeDialog.locator('label', { hasText: '成果标题' }).locator('input').fill('T36成果口径校验（示例）');
      await outcomeDialog.locator('label', { hasText: '成果概述' }).locator('textarea').fill('测试填金额未填口径');
      await outcomeDialog.locator('label', { hasText: '金额（人民币元）' }).locator('input').fill('50000');
      writeRequests.length = 0;
      await outcomeDialog.getByRole('button', { name: '确认登记成果' }).click();
      await expect(outcomeDialog.getByRole('alert')).toContainText('口径');
      expect(writeRequests).toEqual([]);
      await outcomeDialog.getByRole('button', { name: '取消' }).click();

      // 5. /members/withdrawal-candidates: 暂缓空原因
      await page.goto('/members/withdrawal-candidates');
      await page.getByRole('button', { name: '暂缓处理' }).first().click();
      const withdrawDialog = page.getByRole('dialog');
      await expect(withdrawDialog).toBeVisible();
      writeRequests.length = 0;
      await withdrawDialog.getByRole('button', { name: '保存暂缓处理' }).click();
      await expect(withdrawDialog.getByRole('alert')).toContainText('人工处置原因');
      expect(writeRequests).toEqual([]);
      await withdrawDialog.getByRole('button', { name: '取消' }).click();
    } finally {
      await ctx.close();
    }
  });
});
