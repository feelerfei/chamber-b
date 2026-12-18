import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';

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

async function ensureFinanceDemoActive(chairPage: Page) {
  await chairPage.evaluate(async () => {
    const getCsrf = () => {
      const m = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
      return m ? decodeURIComponent(m[1]!) : '';
    };
    const listRes = await fetch('/api/v1/admin/users?q=finance_demo&pageSize=20', {
      credentials: 'include',
    });
    if (!listRes.ok) {
      throw new Error(`Failed to list admin users: ${listRes.status}`);
    }
    const listBody = (await listRes.json()) as {
      data: { items: Array<{ id: string; username: string; status: string }> };
    };
    const financeUser = listBody.data.items.find((u) => u.username === 'finance_demo');
    if (financeUser && financeUser.status !== 'ACTIVE') {
      const patchRes = await fetch(`/api/v1/admin/users/${financeUser.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrf(),
        },
        body: JSON.stringify({ status: 'ACTIVE' }),
      });
      if (!patchRes.ok) {
        throw new Error(`Failed to re-enable finance_demo: ${patchRes.status}`);
      }
    }
  });
}

async function prepareT6MembersAnd2027Assessments(chairPage: Page): Promise<{
  assessmentAId: string;
  assessmentBId: string;
}> {
  return chairPage.evaluate(async () => {
    const getCsrf = () => {
      const m = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
      return m ? decodeURIComponent(m[1]!) : '';
    };
    const postJson = async (url: string, body: Record<string, unknown>) => {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrf(),
        },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`POST ${url} failed (${res.status}): ${text}`);
      }
      return (await res.json()) as { data: Record<string, unknown> };
    };

    const mA = await postJson('/api/v1/members', {
      personName: '贺财务T6甲（示例）',
      primaryOrgName: '天津宁夏收款甲公司T6（示例）',
      titleCode: 'MEMBER',
      remark: 'T6绝密档案备注不可导出给财务（示例）',
    });
    const mB = await postJson('/api/v1/members', {
      personName: '贺财务T6乙（示例）',
      primaryOrgName: '天津宁夏收款乙公司T6（示例）',
      titleCode: 'MEMBER',
    });

    await postJson('/api/v1/dues/years/2027/generate', {});

    const listRes = await fetch('/api/v1/dues/assessments?year=2027&pageSize=100', {
      credentials: 'include',
    });
    if (!listRes.ok) {
      throw new Error(`GET assessments failed: ${listRes.status}`);
    }
    const listBody = (await listRes.json()) as {
      data: { items: Array<{ id: string; memberId: string }> };
    };
    const assessmentA = listBody.data.items.find((i) => i.memberId === String(mA.data.id));
    const assessmentB = listBody.data.items.find((i) => i.memberId === String(mB.data.id));
    if (!assessmentA || !assessmentB) {
      throw new Error('Failed to locate generated 2027 assessments for T6 members');
    }
    return {
      assessmentAId: assessmentA.id,
      assessmentBId: assessmentB.id,
    };
  });
}

test.describe('T6 E2E Smoke Tests (Finance Payments, Overpay Confirm, Export, Chair Void/Reuse, Voucher Split & 390px Mobile)', () => {
  test('财务分次收款、超额二次确认、导出财务裁剪 .xlsx、确认无作废按钮 → 会长无导出/收款按钮 → 理事长作废重录、跨会员凭证拆分确认与 390×844 移动端收款弹窗可用性', async ({
    browser,
  }) => {
    const chairContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const financeContext = await browser.newContext({
      viewport: { width: 1280, height: 840 },
      acceptDownloads: true,
    });
    const presidentContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });

    const chairPage = await chairContext.newPage();
    const financePage = await financeContext.newPage();
    const presidentPage = await presidentContext.newPage();

    try {
      // 1. 理事长登录，若 finance_demo 被前序测试停用则通过账号管理接口重新启用，并准备 T6 专属数据
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);
      await ensureFinanceDemoActive(chairPage);
      const { assessmentAId, assessmentBId } = await prepareT6MembersAnd2027Assessments(chairPage);

      // 2. 财务登录进入 /dues：确认财务核对视图无会员姓名，有「导出 Excel」按钮
      await loginThroughForm(financePage, 'finance_demo');
      await expect(financePage).toHaveURL(/\/dues$/);
      await expect(financePage.getByRole('button', { name: '导出 Excel' })).toBeVisible();
      await expect(financePage.getByText('贺财务T6甲（示例）')).toHaveCount(0);

      // 进入甲公司 2027 会费详情页
      await financePage.goto(`/dues/assessments/${assessmentAId}`);
      await expect(financePage.getByText('天津宁夏收款甲公司T6（示例）').first()).toBeVisible();
      await expect(financePage.getByTestId('finance-void-guidance')).toContainText(
        '如登记有误请联系理事长/秘书长作废后重录',
      );
      await expect(financePage.getByText('贺财务T6甲（示例）')).toHaveCount(0);

      // 2a. A04 财务分两次收款缴清（400 + 600 = 1000）
      await financePage.getByRole('button', { name: '登记收款' }).click();
      let dialog = financePage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('400');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-T6-E2E-001');
      await dialog.getByLabel(/付款人/).fill('甲公司对公户（示例）');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();
      await expect(financePage.getByTestId('summary-paid-amount')).toHaveText('¥400.00');
      await expect(financePage.getByTestId('summary-balance-amount')).toHaveText('¥600.00');

      await financePage.getByRole('button', { name: '登记收款' }).click();
      dialog = financePage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('600');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-T6-E2E-002');
      await dialog.getByLabel(/付款人/).fill('甲公司对公户（示例）');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();
      await expect(financePage.getByTestId('summary-paid-amount')).toHaveText('¥1,000.00');
      await expect(financePage.getByTestId('assessment-status-badge')).toHaveText('已缴清');

      // 确认财务界面绝不显示「作废收款」按钮（DEC-07）
      await expect(financePage.getByRole('button', { name: '作废收款' })).toHaveCount(0);

      // 2b. A05 已缴清再收 200 元 -> 先触发 409 超额弹窗，勾选确认并填原因后入账变为「超额」
      await financePage.getByRole('button', { name: '登记收款' }).click();
      dialog = financePage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('200');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-T6-E2E-003');
      await dialog.getByLabel(/收款备注/).fill('E2E 财务收款备注不可回显（示例）');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();

      const overpayBox = dialog.getByTestId('payment-overpay-confirmation-box');
      await expect(overpayBox).toBeVisible();
      await overpayBox.getByRole('checkbox').check();
      await overpayBox.getByLabel(/超额原因说明/).fill('E2E 重复汇款待退款核对（示例）');
      await dialog.getByRole('button', { name: '确认并登记收款' }).click();

      await expect(financePage.getByTestId('assessment-status-badge')).toHaveText('超额');
      await expect(financePage.getByTestId('summary-paid-amount')).toHaveText('¥1,200.00');
      await expect(financePage.getByRole('button', { name: '作废收款' })).toHaveCount(0);
      // R-01: 财务详情页严禁展示收款备注与内部自由文本原因
      await expect(financePage.getByText('收款备注：')).toHaveCount(0);
      await expect(financePage.getByText('超额确认原因：')).toHaveCount(0);
      await expect(financePage.getByText('E2E 财务收款备注不可回显（示例）')).toHaveCount(0);
      await expect(financePage.getByText('E2E 重复汇款待退款核对（示例）')).toHaveCount(0);

      // 2c. A06 财务在会费台账导出 2027 年度 Excel，并解析验证不含会员姓名/备注
      await financePage.goto('/dues');
      await financePage.getByLabel('筛选会费年度').selectOption('2027');
      const [download] = await Promise.all([
        financePage.waitForEvent('download'),
        financePage.getByRole('button', { name: '导出 Excel' }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(
        /^天津市宁夏商会_2027年度会费台账_\d{8}\.xlsx$/,
      );
      const downloadedPath = await download.path();
      expect(downloadedPath).toBeTruthy();
      const xlsxBuf = await readFile(downloadedPath!);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsxBuf as unknown as ExcelJS.Buffer);
      expect(wb.worksheets.map((ws) => ws.name)).toEqual(['会费台账', '收款流水']);
      let exportedAllText = '';
      for (const ws of wb.worksheets) {
        ws.eachRow((row) => {
          row.eachCell((cell) => {
            exportedAllText += `|${String(cell.value ?? '')}`;
          });
        });
      }
      expect(exportedAllText).toContain('天津宁夏收款甲公司T6（示例）');
      expect(exportedAllText).not.toContain('贺财务T6甲（示例）');
      expect(exportedAllText).not.toContain('T6绝密档案备注不可导出给财务');

      // 3. 会长只读校验：/dues 无「导出 Excel」按钮，详情页无「登记收款」与「作废收款」按钮
      await loginThroughForm(presidentPage, 'president_demo');
      await expect(presidentPage).toHaveURL(/\/stats$/);
      await presidentPage.goto('/dues');
      await expect(presidentPage.getByRole('button', { name: '导出 Excel' })).toHaveCount(0);
      await presidentPage.goto(`/dues/assessments/${assessmentAId}`);
      await expect(presidentPage.getByRole('button', { name: '登记收款' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '作废收款' })).toHaveCount(0);

      // 4. 理事长 A12：先确认理事长可见收款备注与超额原因，随后作废甲公司第 3 笔（¥200.00，PZ-T6-E2E-003），并用原凭证号重录成功
      await chairPage.goto(`/dues/assessments/${assessmentAId}`);
      const targetRow = chairPage
        .getByTestId('payment-row-active')
        .filter({ hasText: 'PZ-T6-E2E-003' });
      await expect(targetRow).toBeVisible();
      await expect(targetRow).toContainText('E2E 财务收款备注不可回显（示例）');
      await expect(targetRow).toContainText('E2E 重复汇款待退款核对（示例）');
      await targetRow.getByRole('button', { name: '作废收款' }).click();

      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/作废原因/).fill('E2E 金额录错作废重录（示例）');
      await dialog.getByRole('button', { name: '确认作废' }).click();

      await expect(chairPage.getByTestId('assessment-status-badge')).toHaveText('已缴清');
      await expect(chairPage.getByTestId('summary-paid-amount')).toHaveText('¥1,000.00');
      const voidedChairRow = chairPage
        .getByTestId('payment-row-voided')
        .filter({ hasText: 'PZ-T6-E2E-003' });
      await expect(voidedChairRow).toBeVisible();
      await expect(voidedChairRow).toContainText('E2E 金额录错作废重录（示例）');

      // R-01: 财务回看已作废收款页，可见「已作废」标签但绝不显示作废原因与收款备注
      await financePage.goto(`/dues/assessments/${assessmentAId}`);
      await expect(
        financePage.getByTestId('payment-row-voided').filter({ hasText: 'PZ-T6-E2E-003' }),
      ).toBeVisible();
      await expect(financePage.getByText('作废原因：')).toHaveCount(0);
      await expect(financePage.getByText('E2E 金额录错作废重录（示例）')).toHaveCount(0);
      await expect(financePage.getByText('收款备注：')).toHaveCount(0);

      // 用已释放的凭证号 PZ-T6-E2E-003 重录 100 元（超额确认后保存成功）
      await chairPage.getByRole('button', { name: '登记收款' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('100');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-T6-E2E-003');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();

      const chairOverpayBox = dialog.getByTestId('payment-overpay-confirmation-box');
      await expect(chairOverpayBox).toBeVisible();
      await chairOverpayBox.getByRole('checkbox').check();
      await chairOverpayBox.getByLabel(/超额原因说明/).fill('原凭证作废后按正确金额重录（示例）');
      await dialog.getByRole('button', { name: '确认并登记收款' }).click();
      await expect(chairPage.getByTestId('summary-paid-amount')).toHaveText('¥1,100.00');

      // 5. 390×844 移动端：在乙公司应缴页跨会员共用凭证号 PZ-T6-E2E-001，触发拆分确认并保存成功，零横向溢出
      await chairPage.setViewportSize({ width: 390, height: 844 });
      await chairPage.goto(`/dues/assessments/${assessmentBId}`);
      await expect(
        chairPage.locator('main').getByText('天津宁夏收款乙公司T6（示例）'),
      ).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      await chairPage.getByRole('button', { name: '登记收款' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/本次收款金额/).fill('500');
      await dialog.getByLabel(/银行回单\/凭证号/).fill('PZ-T6-E2E-001');
      await dialog.getByLabel(/付款人/).fill('集团统一财务打款（示例）');
      await dialog.getByRole('button', { name: '确认登记收款' }).click();

      const splitBox = dialog.getByTestId('payment-voucher-split-confirmation-box');
      await expect(splitBox).toBeVisible();
      await expect(splitBox).toContainText('天津宁夏收款甲公司T6（示例）');
      await expect(splitBox).toContainText('贺财务T6甲（示例）');
      await assertZeroHorizontalOverflow(chairPage);

      await splitBox.getByRole('checkbox').check();
      await dialog.getByRole('button', { name: '确认并登记收款' }).click();

      await expect(chairPage.getByTestId('summary-paid-amount')).toHaveText('¥500.00');
      await expect(chairPage.getByTestId('payment-row-active').first()).toContainText('拆分凭证');
      await assertZeroHorizontalOverflow(chairPage);
    } finally {
      await chairContext.close();
      await financeContext.close();
      await presidentContext.close();
    }
  });
});
