import { expect, test, type Page } from '@playwright/test';

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';

async function loginThroughForm(page: Page, username: string, password: string = DEMO_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('登录密码').fill(password);
  await page.getByRole('button', { name: '登录系统' }).click();
}

async function assertZeroHorizontalOverflow(page: Page) {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowPx).toBeLessThanOrEqual(0);
}

function buildWorkbenchPayload(options: { includeP1: boolean }) {
  const p1Item = {
    assessmentId: '11111111-1111-4111-8111-111111111101',
    memberId: '22222222-2222-4222-8222-222222222201',
    memberName: '贺承诺逾期甲（示例）',
    primaryOrgName: '天津宁夏甲科技公司（示例）',
    titleNameSnapshot: '理事',
    year: 2026,
    status: 'OVERDUE',
    expectedAmountFen: 300000,
    paidAmountFen: 0,
    unpaidAmountFen: 300000,
    effectiveDueDate: '2026-03-25',
    priorityLevel: 1,
    reasonCode: 'PROMISE_OVERDUE',
    reasonLabel: '承诺日已过',
    reminderDate: '2026-12-01',
    latestCommunication: {
      id: '33333333-3333-4333-8333-333333333301',
      commDate: '2026-11-20',
      method: 'PHONE',
      replyType: 'PROMISED_PAY',
      promisedPayDate: '2026-12-01',
      nextFollowUpDate: null,
      content: '承诺 12 月 1 日前对公转账（示例）',
    },
  };

  const p3Item = {
    assessmentId: '11111111-1111-4111-8111-111111111103',
    memberId: '22222222-2222-4222-8222-222222222203',
    memberName: '贺逾期未缴乙（示例）',
    primaryOrgName: '天津宁夏乙制造公司（示例）',
    titleNameSnapshot: '会员',
    year: 2026,
    status: 'OVERDUE',
    expectedAmountFen: 100000,
    paidAmountFen: 0,
    unpaidAmountFen: 100000,
    effectiveDueDate: '2026-03-25',
    priorityLevel: 3,
    reasonCode: 'OVERDUE_UNPAID',
    reasonLabel: '已逾期未结清',
    reminderDate: '2026-03-26',
    latestCommunication: null,
  };

  const actionReminders = options.includeP1 ? [p1Item, p3Item] : [p3Item];

  return {
    data: {
      today: '2026-12-11',
      selectedYear: 2026,
      availableYears: [2026, 2025],
      counts: {
        actionTotal: actionReminders.length,
        promiseOverdue: options.includeP1 ? 1 : 0,
        followUpDue: 0,
        overdueUnpaid: 1,
        dueSoon: 0,
        pendingVerify: 0,
        tbdAmount: 0,
      },
      actionReminders,
      pendingVerifyList: [],
      tbdAmountList: [],
    },
  };
}

test.describe('T17 QA Second-Round Regression Fixes (BUG-16 & BUG-15)', () => {
  test('BUG-16: /workbench P1 KPI card filters P1 reminders, toggles back, resets on tab/KPI/clear, handles P1=0 empty state, and keeps 0px overflow on desktop & mobile', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);

      let includeP1 = true;
      await page.route('**/api/v1/workbench/reminders**', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(buildWorkbenchPayload({ includeP1 })),
        });
      });

      await page.reload();
      const kpiAction = page.getByTestId('wb-kpi-action');
      const kpiP1 = page.getByTestId('wb-kpi-p1');
      const panelAction = page.getByTestId('wb-panel-action');

      await expect(kpiAction).toBeVisible();
      await expect(kpiP1).toBeVisible();
      await expect(kpiAction).toHaveAttribute('aria-pressed', 'true');
      await expect(kpiP1).toHaveAttribute('aria-pressed', 'false');
      await expect(panelAction.locator('article')).toHaveCount(2);
      await expect(page.getByTestId('wb-p1-filter-banner')).toHaveCount(0);

      // 1. 点击 wb-kpi-p1 -> 仅展示 priorityLevel === 1 的提醒卡片并高亮 wb-kpi-p1
      await kpiP1.click();
      await expect(kpiP1).toHaveAttribute('aria-pressed', 'true');
      await expect(kpiAction).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('wb-p1-filter-banner')).toBeVisible();
      await expect(page.getByTestId('wb-p1-filter-banner')).toContainText(
        '当前仅展示 P1 · 承诺日已过（1 条）',
      );
      await expect(panelAction.locator('article')).toHaveCount(1);
      await expect(panelAction.locator('article').first()).toHaveAttribute('data-priority-level', '1');
      await assertZeroHorizontalOverflow(page);

      // 移动端 390×844 下提示条与列表无横向溢出
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId('wb-p1-filter-banner')).toBeVisible();
      await assertZeroHorizontalOverflow(page);
      await page.setViewportSize({ width: 1280, height: 800 });

      // 2. 再次点击 wb-kpi-p1 -> 切回全部待催缴
      await kpiP1.click();
      await expect(kpiP1).toHaveAttribute('aria-pressed', 'false');
      await expect(kpiAction).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('wb-p1-filter-banner')).toHaveCount(0);
      await expect(panelAction.locator('article')).toHaveCount(2);

      // 3. 再次开启 P1 筛选 -> 点击「查看全部待催缴」清除按钮恢复全量
      await kpiP1.click();
      await expect(panelAction.locator('article')).toHaveCount(1);
      await page.getByTestId('wb-clear-priority-filter').click();
      await expect(kpiP1).toHaveAttribute('aria-pressed', 'false');
      await expect(kpiAction).toHaveAttribute('aria-pressed', 'true');
      await expect(panelAction.locator('article')).toHaveCount(2);

      // 4. 开启 P1 筛选 -> 点击 wb-kpi-action 恢复全量
      await kpiP1.click();
      await expect(panelAction.locator('article')).toHaveCount(1);
      await kpiAction.click();
      await expect(kpiP1).toHaveAttribute('aria-pressed', 'false');
      await expect(kpiAction).toHaveAttribute('aria-pressed', 'true');
      await expect(panelAction.locator('article')).toHaveCount(2);

      // 5. 开启 P1 筛选 -> 切换至「待核实清单」Tab 再切回「待催缴提醒」Tab -> 默认全量
      await kpiP1.click();
      await expect(panelAction.locator('article')).toHaveCount(1);
      await page.getByRole('tab', { name: /待核实清单/ }).click();
      await expect(page.getByTestId('wb-panel-pending-verify')).toBeVisible();
      await page.getByRole('tab', { name: /待催缴提醒/ }).click();
      await expect(kpiP1).toHaveAttribute('aria-pressed', 'false');
      await expect(kpiAction).toHaveAttribute('aria-pressed', 'true');
      await expect(panelAction.locator('article')).toHaveCount(2);

      // 6. P1 = 0 空态：开启 P1 筛选展示准确 P1 专属空态文案，而非“暂无待催缴提醒项”
      includeP1 = false;
      await page.reload();
      await expect(panelAction.locator('article')).toHaveCount(1);
      await kpiP1.click();
      await expect(page.getByTestId('wb-p1-filter-banner')).toContainText(
        '当前仅展示 P1 · 承诺日已过（0 条）',
      );
      await expect(panelAction.locator('article')).toHaveCount(0);
      await expect(panelAction).toContainText('当前年度范围内暂无「P1 · 承诺日已过」待催缴提醒项。');
      await expect(panelAction).not.toContainText('当前年度范围内暂无待催缴提醒项');
    } finally {
      await context.close();
    }
  });

  test('BUG-15: /ai SafeMarkdown preserves masked phone numbers (****) across paragraphs, lists, blockquotes, and tables while blocking XSS', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);

      await page.goto('/ai');
      await expect(page.getByRole('heading', { name: 'AI 助手', level: 1 })).toBeVisible();

      await page.route('**/api/v1/ai/chat', async (route) => {
        const now = new Date().toISOString();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              conversation: {
                id: '44444444-4444-4444-8444-444444444444',
                title: '查询脱敏联系方式',
                createdAt: now,
                updatedAt: now,
              },
              userMessage: {
                id: '55555555-5555-4555-8555-555555555555',
                conversationId: '44444444-4444-4444-8444-444444444444',
                role: 'USER',
                content: '查询脱敏联系方式',
                toolCalls: null,
                factCards: null,
                citations: null,
                numericCheck: null,
                isBlockedIntent: false,
                createdAt: now,
              },
              assistantMessage: {
                id: '66666666-6666-4666-8666-666666666666',
                conversationId: '44444444-4444-4444-8444-444444444444',
                role: 'ASSISTANT',
                content: [
                  '会员手机：138****9876，联系人手机：139****1111',
                  '',
                  '- **联系方式**：138****9876 / *备用* 139****1111 / `136****2222`',
                  '- 包裹测试：**137****3333** 与 <script>window.__t17Xss=1</script><img src=x onerror="window.__t17Xss=2">',
                  '',
                  '> 优先联系 138****9876 或 139****1111 复核。',
                  '',
                  '| 会员姓名 | 脱敏手机号 |',
                  '| --- | --- |',
                  '| 贺示例（示例） | 138****9876 / 139****1111 |',
                ].join('\n'),
                toolCalls: [],
                factCards: [],
                citations: [],
                numericCheck: { passed: true, ungroundedValues: [] },
                isBlockedIntent: false,
                createdAt: now,
              },
              factCards: [],
              citations: [],
              numericCheck: { passed: true, ungroundedValues: [] },
              blockedIntent: null,
            },
          }),
        });
      });

      await page.getByLabel('输入只读查询问题').fill('查询脱敏联系方式');
      await page.getByRole('button', { name: '发送查询' }).click();

      const mdBox = page.getByTestId('ai-safe-markdown').last();
      await expect(mdBox).toBeVisible();

      // 同行双掩码手机号不触发跨手机号 <strong> 吞星号
      const firstPara = mdBox.locator('p').first();
      await expect(firstPara).toHaveText('会员手机：138****9876，联系人手机：139****1111');
      await expect(firstPara.locator('strong')).toHaveCount(0);
      await expect(firstPara.locator('em')).toHaveCount(0);

      // 列表、引用块、表格中的掩码手机号与常规加粗/斜体/行内代码均准确渲染
      await expect(mdBox.locator('ul li').first()).toContainText('138****9876');
      await expect(mdBox.locator('ul li').first()).toContainText('139****1111');
      await expect(mdBox.locator('ul li').first().locator('code')).toHaveText('136****2222');
      await expect(mdBox.locator('ul li').nth(1).locator('strong')).toHaveText('137****3333');
      await expect(mdBox.locator('blockquote')).toContainText('138****9876 或 139****1111');
      await expect(mdBox.locator('table td').nth(1)).toHaveText('138****9876 / 139****1111');

      // 防 XSS 底线保持 100% 有效
      await expect(mdBox.locator('script')).toHaveCount(0);
      await expect(mdBox.locator('img')).toHaveCount(0);
      const xssTriggered = await page.evaluate(
        () => Boolean((window as unknown as { __t17Xss?: number }).__t17Xss),
      );
      expect(xssTriggered).toBe(false);
    } finally {
      await context.close();
    }
  });
});
