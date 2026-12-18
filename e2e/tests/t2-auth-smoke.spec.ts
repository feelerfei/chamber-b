import { expect, test, type Page } from '@playwright/test';

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';

async function loginThroughForm(page: Page, username: string, password: string = DEMO_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('登录密码').fill(password);
  await page.getByRole('button', { name: '登录系统' }).click();
}

test.describe('T2 E2E Smoke Tests (Auth, RBAC /no-access, Immediate Revocation A08)', () => {
  test('A13: 其他副会长登录仅展示“暂无可用模块，请联系理事长开通”且无法进入业务页', async ({
    page,
  }) => {
    await loginThroughForm(page, 'vp_demo');

    await expect(page).toHaveURL(/\/no-access$/);
    await expect(page.getByText('暂无可用模块，请联系理事长开通')).toBeVisible();

    // 尝试手工输入受控路由应自动跳回 /no-access
    await page.goto('/admin/users');
    await expect(page).toHaveURL(/\/no-access$/);
    await expect(page.getByText('暂无可用模块，请联系理事长开通')).toBeVisible();
  });

  test('理事长登录后可访问账号管理与只读审计日志，且 390px 移动端零横向溢出', async ({
    page,
  }) => {
    await loginThroughForm(page, 'chair_demo');

    await expect(page).toHaveURL(/\/workbench$/);
    await expect(page.getByText('理事长（示例）')).toBeVisible();

    // 进入变更审计页并展开查看审计详情
    await page.getByRole('link', { name: '变更审计' }).click();
    await expect(page).toHaveURL(/\/admin\/audit-logs$/);
    await expect(page.getByRole('heading', { name: '系统变更审计', level: 1 })).toBeVisible();
    await expect(page.locator('table').getByText('账号登录').first()).toBeVisible();

    await page.getByRole('button', { name: '展开' }).first().click();
    await expect(page.getByText('变更后快照（已脱敏）')).toBeVisible();

    // 切换 390×844 手机视口检查账号管理页与抽屉导航无横向溢出
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/users');
    await expect(page.getByText('内部账号管理')).toBeVisible();

    const overflowPx = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflowPx).toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: '打开导航菜单' }).click();
    await expect(page.getByRole('button', { name: '关闭菜单' })).toBeVisible();
    await page.getByRole('button', { name: '关闭菜单' }).click();
  });

  test('A08: 理事长停用自己被拦截；停用财务后财务已登录会话立即失效下线', async ({
    browser,
  }) => {
    const chairContext = await browser.newContext();
    const financeContext = await browser.newContext();
    const chairPage = await chairContext.newPage();
    const financePage = await financeContext.newPage();

    try {
      // 1. 财务登录进入 /dues
      await loginThroughForm(financePage, 'finance_demo');
      await expect(financePage).toHaveURL(/\/dues$/);
      await expect(financePage.getByRole('heading', { name: '会费台账', level: 1 })).toBeVisible();
      await expect(financePage.getByRole('link', { name: '账号管理' })).toHaveCount(0);

      // 2. 理事长登录进入 /admin/users
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);
      await chairPage.getByRole('link', { name: '账号管理' }).click();
      await expect(chairPage).toHaveURL(/\/admin\/users$/);

      // 3. S-01 + A08: 当前登录管理员行「停用」按钮前置禁用；通过编辑弹窗提交停用自己仍被服务端 400 SELF_LOCKOUT_FORBIDDEN 拒绝
      const chairRow = chairPage.getByTestId('user-row-chair_demo');
      const chairDisableBtn = chairRow.getByRole('button', { name: '停用' });
      await expect(chairDisableBtn).toBeDisabled();
      await expect(chairDisableBtn).toHaveAttribute('title', '不可停用当前登录的管理员账号');
      await chairRow.getByRole('button', { name: '编辑' }).click();
      await chairPage.getByLabel('账号状态').selectOption('DISABLED');
      await chairPage.getByRole('button', { name: '保存修改' }).click();
      await expect(chairPage.getByRole('dialog').getByText('禁止停用当前登录的管理员账号')).toBeVisible();
      await chairPage.getByRole('dialog').getByRole('button', { name: '取消' }).click();

      // 4. 理事长停用财务账号
      const financeRow = chairPage.getByTestId('user-row-finance_demo');
      await financeRow.getByRole('button', { name: '停用' }).click();
      await chairPage.getByRole('button', { name: '确认停用' }).click();
      await expect(financeRow.getByText('已停用')).toBeVisible();

      // 5. 财务端发起下一次请求/刷新立即下线跳回 /login
      const meStatus = await financePage.evaluate(async () => {
        const res = await fetch('/api/v1/auth/me', { credentials: 'include' });
        return res.status;
      });
      expect(meStatus).toBe(401);

      await financePage.reload();
      await expect(financePage).toHaveURL(/\/login/);

      // 6. 恢复启用 finance_demo，确保不污染后续 E2E 用例
      await financeRow.getByRole('button', { name: '启用' }).click();
      await expect(financeRow.getByText('正常')).toBeVisible();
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
        // Ignore cleanup errors if chairPage was never logged in
      }
      await chairContext.close();
      await financeContext.close();
    }
  });
});
