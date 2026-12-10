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

test.describe('T5 E2E Smoke Tests (Dues Rules Versioning, A02 Generate & Idempotency, Amount/Deferral/PendingVerify/InvoiceCert & 390px Mobile)', () => {
  test('理事长走通规则版本（查看 2025/2026/2027、新增与升级 2028）→ A02 批量生成与幂等重跑 → 调额/延期/待核实/票证 → 会长只读 → 390×844 零横向溢出', async ({
    browser,
  }) => {
    const chairContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const presidentContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const chairPage = await chairContext.newPage();
    const presidentPage = await presidentContext.newPage();

    try {
      // 1. 理事长登录
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);

      // 2. 先准备 2 名 T5 专属正常会员（1 名秘书长验证 10,000 元，1 名无职务验证 TBD 待定）
      await chairPage.getByRole('link', { name: '会员名册' }).click();
      await expect(chairPage).toHaveURL(/\/members$/);

      await chairPage.getByRole('button', { name: '新增会员' }).click();
      let dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/会员姓名/).fill('贺秘书T5（示例）');
      await dialog.getByLabel(/主单位名称/).fill('天津宁夏秘书实业有限公司T5（示例）');
      await dialog.getByLabel('在任商会职务').selectOption('SECRETARY_GENERAL');
      await dialog.getByRole('button', { name: '确认建档' }).click();
      await expect(chairPage).toHaveURL(/\/members\/[0-9a-f-]+$/);

      await chairPage.getByRole('link', { name: '会员名册', exact: true }).click();
      await chairPage.getByRole('button', { name: '新增会员' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/会员姓名/).fill('贺待定T5（示例）');
      await dialog.getByLabel(/主单位名称/).fill('天津宁夏待定商贸有限公司T5（示例）');
      await dialog.getByRole('button', { name: '确认建档' }).click();
      await expect(chairPage).toHaveURL(/\/members\/[0-9a-f-]+$/);
      const tbdMemberUrl = chairPage.url();

      // 3. 进入 /config -> 「年度会费规则」查看预置 2025/2026/2027，平滑新增 2028 并升级 v2
      await chairPage.getByRole('link', { name: '规则配置' }).click();
      await expect(chairPage).toHaveURL(/\/config$/);
      await chairPage.getByRole('tab', { name: '年度会费规则' }).click();

      await expect(chairPage.getByTestId('dues-rule-year-2025')).toBeVisible();
      await expect(chairPage.getByTestId('dues-rule-year-2026')).toBeVisible();
      await expect(chairPage.getByTestId('dues-rule-year-2027')).toBeVisible();

      // 新增 2028 年度规则 v1
      await chairPage.getByRole('button', { name: '新增年度规则' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/会费年度/).fill('2028');
      await dialog.getByLabel('版本变更说明').fill('E2E 新增 2028 年度默认规则（示例）');
      await dialog.getByRole('button', { name: '确认保存新版本' }).click();
      await expect(chairPage.getByRole('status')).toContainText('已保存 2028 年度会费规则 v1');

      const year2028Card = chairPage.getByTestId('dues-rule-year-2028');
      await expect(year2028Card).toBeVisible();
      await expect(year2028Card).toContainText('v1 · 当前生效');

      // 升级 2028 年度规则至 v2（将会员标准调整为 1200 元）并验证历史版本保留 v1
      await year2028Card.getByRole('button', { name: '升级新版本' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel('会员年费标准').fill('1200');
      await dialog.getByLabel('版本变更说明').fill('E2E 升级 2028 v2 标准（示例）');
      await dialog.getByRole('button', { name: '确认保存新版本' }).click();
      await expect(chairPage.getByRole('status')).toContainText('已保存 2028 年度会费规则 v2');
      await expect(year2028Card).toContainText('v2 · 当前生效');
      await expect(year2028Card).toContainText('¥1,200.00');

      await year2028Card.getByRole('button', { name: /历史版本/ }).click();
      await expect(year2028Card).toContainText('v1 · 历史版本');

      // 4. 进入 /dues 批量生成 2028 年度应缴（A02）并验证幂等重跑
      await chairPage.getByRole('link', { name: '会费台账', exact: true }).click();
      await expect(chairPage).toHaveURL(/\/dues$/);
      await expect(chairPage.getByRole('heading', { name: '会费台账', level: 1 })).toBeVisible();

      await chairPage.getByRole('button', { name: '批量生成年度应缴' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByRole('button', { name: '2028 年' }).click();
      await dialog.getByRole('button', { name: '确认生成' }).click();

      const genBanner = chairPage.getByTestId('generate-result-banner');
      await expect(genBanner).toBeVisible();
      await expect(genBanner).toContainText('2028 年度会费应缴批量生成完成（采用规则 v2');
      await expect(genBanner).not.toContainText('本次新建 0 条');

      // 核验秘书长金额为 ¥10,000.00
      await chairPage.getByLabel('搜索主单位名称或会员姓名').fill('贺秘书T5（示例）');
      await chairPage.getByRole('button', { name: '查询' }).click();
      const secRow = chairPage.locator('tbody tr').first();
      await expect(secRow).toContainText('贺秘书T5（示例）');
      await expect(secRow).toContainText('秘书长');
      await expect(secRow).toContainText('¥10,000.00');

      // 幂等重跑 2028 生成 -> 必须显示「本次新建 0 条」
      await chairPage.getByRole('button', { name: '批量生成年度应缴' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByRole('button', { name: '2028 年' }).click();
      await dialog.getByRole('button', { name: '确认生成' }).click();
      await expect(genBanner).toContainText('本次新建 0 条');

      // 5. 搜索无职务待定会员并进入会费详情页 /dues/assessments/:id
      await chairPage.getByLabel('搜索主单位名称或会员姓名').fill('贺待定T5（示例）');
      await chairPage.getByRole('button', { name: '查询' }).click();
      const tbdRow = chairPage.locator('tbody tr').first();
      await expect(tbdRow).toContainText('贺待定T5（示例）');
      await expect(tbdRow).toContainText('待定');
      await tbdRow.getByRole('link', { name: '查看详情' }).click();

      await expect(chairPage).toHaveURL(/\/dues\/assessments\/[0-9a-f-]+$/);
      const assessmentDetailUrl = chairPage.url();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('待定');
      await expect(chairPage.getByTestId('summary-expected-amount')).toHaveText('待定');

      // 5a. 调整应缴：先调为 0 -> 免缴，再调为 1000 -> 未缴
      await chairPage.getByRole('button', { name: '调整应缴金额' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/新应缴金额/).fill('0');
      await dialog.getByLabel(/调整原因/).fill('E2E 临时免缴测试（示例）');
      await dialog.getByRole('button', { name: '保存调整' }).click();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('免缴');

      await chairPage.getByRole('button', { name: '调整应缴金额' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/新应缴金额/).fill('1000');
      await dialog.getByLabel(/调整原因/).fill('E2E 确认按会员标准收缴（示例）');
      await dialog.getByRole('button', { name: '保存调整' }).click();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('未缴');
      await expect(chairPage.getByTestId('summary-expected-amount')).toHaveText('¥1,000.00');

      // 5b. 延期：先填早于截止日 2028-03-20 被 422 拦截，再填 2099-06-30 成功进入已延期，再取消延期
      await chairPage.getByRole('button', { name: '登记延期' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/延期截止日期/).fill('2028-03-20');
      await dialog.getByLabel(/延期原因/).fill('测试非法早于截止日（示例）');
      await dialog.getByRole('button', { name: '确认登记延期' }).click();
      await expect(dialog.getByRole('alert')).toContainText('必须严格晚于当年缴费截止日');

      await dialog.getByLabel(/延期截止日期/).fill('2099-06-30');
      await dialog.getByLabel(/延期原因/).fill('理事长同意延期至 2099 年（示例）');
      await dialog.getByRole('button', { name: '确认登记延期' }).click();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('已延期');

      await chairPage.getByRole('button', { name: '取消延期' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/取消延期原因/).fill('测试取消延期恢复截止日（示例）');
      await dialog.getByRole('button', { name: '确认取消延期' }).click();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('未缴');

      // 5c. A09 待核实标记与解除
      await chairPage.getByRole('button', { name: '标记待核实' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/标记待核实原因/).fill('历史流水待核实（示例）');
      await dialog.getByRole('button', { name: '确认标记待核实' }).click();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('待核实');
      await expect(
        chairPage.getByText('当前处于「待核实」状态（禁止登记收款，不计入应收/未收/逾期统计）'),
      ).toBeVisible();

      await chairPage.getByRole('button', { name: '解除待核实' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/核实解除依据/).fill('已与财务核对确认未缴（示例）');
      await dialog.getByRole('button', { name: '确认解除待核实' }).click();
      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('未缴');

      // 5d. 开票与发证独立维护（未收款时也可独立维护）
      await chairPage.getByRole('button', { name: '维护开票与发证' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel('开票状态').selectOption('ISSUED');
      await dialog.getByLabel('发票号码').fill('FP-2028-T5-001');
      await dialog.getByLabel('开票日期').fill('2028-03-10');
      await dialog.getByLabel('发证状态').selectOption('ISSUED');
      await dialog.getByLabel('发证日期').fill('2028-03-12');
      await dialog.getByRole('button', { name: '保存票证状态' }).click();
      await expect(chairPage.getByTestId('invoice-status-card')).toContainText('已开票');
      await expect(chairPage.getByTestId('invoice-status-card')).toContainText('FP-2028-T5-001');
      await expect(chairPage.getByTestId('certificate-status-card')).toContainText('已发证');

      // 6. 验证会员详情页历年会费摘要可点击直达会费详情页
      await chairPage.goto(tbdMemberUrl);
      const duesLink = chairPage.getByRole('link', { name: /2028 年度/ });
      await expect(duesLink).toBeVisible();
      await duesLink.click();
      await expect(chairPage).toHaveURL(assessmentDetailUrl);

      // 7. 会长只读校验：可查台账与详情，无任何写入按钮
      await loginThroughForm(presidentPage, 'president_demo');
      await expect(presidentPage).toHaveURL(/\/stats$/);
      await presidentPage.getByRole('link', { name: '会费台账', exact: true }).click();
      await expect(presidentPage).toHaveURL(/\/dues$/);
      await expect(presidentPage.getByRole('button', { name: '批量生成年度应缴' })).toHaveCount(0);

      await presidentPage.goto(assessmentDetailUrl);
      await expect(presidentPage.getByText('贺待定T5（示例）')).toBeVisible();
      await expect(presidentPage.getByRole('button', { name: '调整应缴金额' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '登记延期' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '标记待核实' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '维护开票与发证' })).toHaveCount(0);

      // 8. 390×844 移动端校验：/dues 与 /dues/assessments/:id 零横向溢出且弹窗按钮完整可点
      await chairPage.setViewportSize({ width: 390, height: 844 });

      await chairPage.goto('/dues');
      await expect(chairPage.getByRole('heading', { name: '会费台账', level: 1 })).toBeVisible();
      await expect(chairPage.getByText('查看详情').filter({ visible: true }).first()).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      await chairPage.goto(assessmentDetailUrl);
      await expect(chairPage.getByTestId('assessment-status-badge')).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // 移动端打开「调整应缴金额」弹窗，校验提交按钮在 390×844 视口内不被截断
      await chairPage.getByRole('button', { name: '调整应缴金额' }).click();
      const saveBtn = chairPage.getByRole('button', { name: '保存调整' });
      await saveBtn.scrollIntoViewIfNeeded();
      await expect(saveBtn).toBeVisible();
      const btnBox = await saveBtn.boundingBox();
      expect(btnBox).not.toBeNull();
      expect(btnBox!.x).toBeGreaterThanOrEqual(0);
      expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(390);
      expect(btnBox!.y + btnBox!.height).toBeLessThanOrEqual(844);
      await chairPage.getByRole('button', { name: '取消' }).click();
    } finally {
      await chairContext.close();
      await presidentContext.close();
    }
  });
});
