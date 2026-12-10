import { expect, test, type Page } from '@playwright/test';

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const SYNTHETIC_PHONE_T7 = '13900007711'; // check-secrets:allow-synthetic-phone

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

async function prepareT7Fixtures(chairPage: Page): Promise<{
  a03MemberId: string;
  a03AssessmentId: string;
  a09AssessmentId: string;
  missingMemberId: string;
}> {
  return chairPage.evaluate(
    async ({ phone }) => {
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

      const mA03 = await postJson('/api/v1/members', {
        personName: '贺催缴T7甲（示例）',
        primaryOrgName: '天津宁夏催缴T7甲公司（示例）',
        titleCode: 'MEMBER',
        phone,
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'MANUFACTURING',
      });
      const mA09 = await postJson('/api/v1/members', {
        personName: '贺待核实T7乙（示例）',
        primaryOrgName: '天津宁夏待核实T7乙公司（示例）',
        titleCode: 'COUNCIL_MEMBER',
        phone,
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'IT_SOFTWARE',
      });
      const mMissing = await postJson('/api/v1/members', {
        personName: '贺待补T7丙（示例）',
        primaryOrgName: '天津宁夏待补T7丙公司（示例）',
        titleCode: 'MEMBER',
        phone,
      });

      // 生成 2025 年度应缴（2025-03-25 恒定为已逾期）
      await postJson('/api/v1/dues/years/2025/generate', {});

      const listRes = await fetch('/api/v1/dues/assessments?year=2025&pageSize=100', {
        credentials: 'include',
      });
      if (!listRes.ok) {
        throw new Error(`GET assessments failed: ${listRes.status}`);
      }
      const listBody = (await listRes.json()) as {
        data: { items: Array<{ id: string; memberId: string }> };
      };
      const a03 = listBody.data.items.find((i) => i.memberId === String(mA03.data.id));
      const a09 = listBody.data.items.find((i) => i.memberId === String(mA09.data.id));
      if (!a03 || !a09) {
        throw new Error('Failed to find generated 2025 assessments for T7');
      }

      // 将乙公司标记为待核实（A09）
      await postJson(`/api/v1/dues/assessments/${a09.id}/pending-verify`, {
        action: 'MARK',
        reason: 'E2E 历史对账待核实（示例）',
      });

      return {
        a03MemberId: String(mA03.data.id),
        a03AssessmentId: a03.id,
        a09AssessmentId: a09.id,
        missingMemberId: String(mMissing.data.id),
      };
    },
    { phone: SYNTHETIC_PHONE_T7 },
  );
}

test.describe('T7 E2E Smoke Tests (A03 Workbench P1->P3 Override, A07 President Stats Drill-Down & A10 390px Mobile)', () => {
  test('A03 理事长工作台 P1 承诺已过 → 同日登记拒绝覆盖转 P3 + 时间线；A07 会长统计下钻只读无手机号；A10 390×844 工作台→会员详情→弹窗登记沟通零横向溢出', async ({
    browser,
  }) => {
    const chairContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const presidentContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });

    const chairPage = await chairContext.newPage();
    const presidentPage = await presidentContext.newPage();

    try {
      // 1. 理事长登录进入 /workbench，准备 T7 虚构测试数据
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);
      await expect(chairPage.getByRole('heading', { name: '理事长工作台', level: 1 })).toBeVisible();

      // 确认工作台绝不展示职务 1/3 比例报警（PRD 4.6.4）
      await expect(chairPage.getByTestId('title-ratio-card')).toHaveCount(0);

      const { a03MemberId, a03AssessmentId, a09AssessmentId } = await prepareT7Fixtures(chairPage);

      // 2. A03：先在工作台切换至 2025 年度，为甲公司登记过期“承诺缴费”（2025-04-01）-> 立即变为 P1 承诺日已过
      await chairPage.goto('/workbench');
      await expect(chairPage.getByTestId('wb-kpi-action')).toBeVisible();
      await chairPage.getByLabel('切换工作台年度').selectOption('2025');

      const a03Card = chairPage.getByTestId(`wb-action-card-${a03AssessmentId}`);
      await expect(a03Card).toBeVisible();
      await expect(a03Card).toHaveAttribute('data-reason-code', 'OVERDUE_UNPAID');

      await a03Card.getByRole('button', { name: '登记沟通' }).click();
      let dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/沟通日期/).fill('2025-03-28');
      await dialog.getByLabel(/沟通方式/).selectOption('PHONE');
      await dialog.getByLabel(/对方答复类型/).selectOption('PROMISED_PAY');
      await dialog.getByLabel(/承诺缴费日期/).fill('2025-04-01');
      await dialog.getByLabel(/对接人/).fill('贺联系人T7（示例）');
      await dialog.getByLabel(/沟通内容/).fill('电话沟通，对方承诺 2025-04-01 前转账（示例）');
      await dialog.getByRole('button', { name: '保存沟通记录' }).click();

      await expect(a03Card).toHaveAttribute('data-reason-code', 'PROMISE_OVERDUE');
      await expect(a03Card.getByTestId('reminder-priority-badge')).toContainText('P1 · 承诺日已过');

      // 2b. 同日再登记“拒绝”沟通 -> 立即覆盖旧承诺，转为 P3 逾期未缴
      await a03Card.getByRole('button', { name: '登记沟通' }).click();
      dialog = chairPage.getByRole('dialog');
      await dialog.getByLabel(/沟通日期/).fill('2025-03-28');
      await dialog.getByLabel(/沟通方式/).selectOption('IN_PERSON');
      await dialog.getByLabel(/对方答复类型/).selectOption('REFUSED');
      await dialog.getByLabel(/沟通内容/).fill('同日二次面谈对方明确拒绝缴纳（示例）');
      await dialog.getByRole('button', { name: '保存沟通记录' }).click();

      await expect(a03Card).toHaveAttribute('data-reason-code', 'OVERDUE_UNPAID');
      await expect(a03Card.getByTestId('reminder-priority-badge')).toContainText('P3 · 逾期未缴');

      // 2c. 校验待核实清单（A09）
      await chairPage.getByRole('tab', { name: /待核实清单/ }).click();
      await expect(chairPage.getByTestId(`wb-pending-card-${a09AssessmentId}`)).toBeVisible();
      await chairPage.getByRole('tab', { name: /待催缴提醒/ }).click();

      // 2d. 进入会费详情页核验两条沟通倒序完整展示
      await chairPage.goto(`/dues/assessments/${a03AssessmentId}`);
      const commSection = chairPage.getByTestId('assessment-communications-section');
      await expect(commSection).toContainText('同日二次面谈对方明确拒绝缴纳（示例）');
      await expect(commSection).toContainText('电话沟通，对方承诺 2025-04-01 前转账（示例）');

      // 3. A07：会长登录默认落 /stats，核对比例卡/恒等式卡，并点击下钻至会员与会费（全只读、零手机号）
      await loginThroughForm(presidentPage, 'president_demo');
      await expect(presidentPage).toHaveURL(/\/stats$/);
      await expect(presidentPage.getByTestId('title-ratio-card')).toBeVisible();
      await expect(presidentPage.getByTestId('stats-identities-box')).toContainText(
        '账实核对双恒等式校验通过',
      );
      // 回归护栏：统计页下钻链接文案不与侧栏导航「会员名册」「会费台账」发生 strict mode 冲突
      await expect(presidentPage.getByRole('link', { name: '会员名册' })).toHaveCount(1);
      await expect(presidentPage.getByRole('link', { name: '会费台账' })).toHaveCount(1);
      await expect(presidentPage.getByTestId('stats-drill-members-all')).toContainText(
        '查看全部正常会员',
      );

      // 会长试图手工进入 /workbench 必须被重定向回 /stats（DEC-05）
      await presidentPage.goto('/workbench');
      await expect(presidentPage).toHaveURL(/\/stats$/);

      // 切换统计年度为 2025 并点击「未填写（待补）」单位类型下钻至 /members
      await presidentPage.getByLabel('选择统计年度').selectOption('2025');
      await expect(
        presidentPage.getByRole('heading', { name: '2025 年度会费收缴与对账概况' }),
      ).toBeVisible();
      await presidentPage.getByTestId('stats-drill-member-unitTypeCode-MISSING').click();
      await expect(presidentPage).toHaveURL(/\/members\?.*unitTypeCode=MISSING/);
      await expect(presidentPage.getByLabel('按单位类型筛选')).toHaveValue('MISSING');
      await expect(presidentPage.locator('table').getByText('贺待补T7丙（示例）')).toBeVisible();
      await expect(presidentPage.getByRole('button', { name: '新增会员' })).toHaveCount(0);
      const membersBodyText = await presidentPage.locator('body').innerText();
      expect(membersBodyText).not.toContain(SYNTHETIC_PHONE_T7);
      expect(membersBodyText).not.toContain('手机号');

      // 返回 /stats 切换 2025 年度，点击「已逾期」状态数字下钻至 /dues
      await presidentPage.goto('/stats');
      await expect(presidentPage.getByTestId('title-ratio-card')).toBeVisible();
      await presidentPage.getByLabel('选择统计年度').selectOption('2025');
      await expect(
        presidentPage.getByRole('heading', { name: '2025 年度会费收缴与对账概况' }),
      ).toBeVisible();
      await presidentPage.getByTestId('stats-drill-dues-status-OVERDUE').click();
      await expect(presidentPage).toHaveURL(/\/dues\?year=2025&status=OVERDUE/);
      await expect(presidentPage.getByLabel('筛选会费年度')).toHaveValue('2025');
      await expect(presidentPage.getByLabel('筛选会费状态')).toHaveValue('OVERDUE');
      await expect(presidentPage.getByRole('button', { name: '批量生成年度应缴' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '导出 Excel' })).toHaveCount(0);

      // 会长进入会费详情只读查看沟通记录，无「登记沟通」写按钮
      await presidentPage.goto(`/dues/assessments/${a03AssessmentId}`);
      await expect(presidentPage.getByTestId('assessment-communications-section')).toContainText(
        '同日二次面谈对方明确拒绝缴纳（示例）',
      );
      await expect(presidentPage.getByRole('button', { name: '登记沟通' })).toHaveCount(0);

      // 4. A10：390×844 手机视口：打开工作台 → 进入会员详情 → 点击登记沟通弹窗并提交，全程零横向溢出且按钮完整可点
      await chairPage.setViewportSize({ width: 390, height: 844 });
      await chairPage.goto('/workbench');
      await expect(chairPage.getByTestId('wb-kpi-action')).toBeVisible();
      await chairPage.getByLabel('切换工作台年度').selectOption('2025');
      const mobileCard = chairPage.getByTestId(`wb-action-card-${a03AssessmentId}`);
      await expect(mobileCard).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // 从工作台卡片直达会员详情页
      await mobileCard.getByRole('link', { name: '会员档案' }).click();
      await expect(chairPage).toHaveURL(new RegExp(`/members/${a03MemberId}$`));
      await expect(
        chairPage.getByRole('heading', { name: '贺催缴T7甲（示例）', exact: true }),
      ).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // 在会员详情历年会费卡片点击「登记沟通」并校验 390×844 弹窗提交按钮完整可点无截断
      const mobileCommBtn = chairPage.getByTestId(`member-dues-comm-btn-${a03AssessmentId}`);
      await mobileCommBtn.scrollIntoViewIfNeeded();
      await mobileCommBtn.click();

      const mobileDialog = chairPage.getByRole('dialog');
      await expect(mobileDialog).toBeVisible();
      await mobileDialog.getByLabel(/沟通方式/).selectOption('WECHAT');
      await mobileDialog.getByLabel(/对方答复类型/).selectOption('NO_REPLY');
      await mobileDialog.getByLabel(/沟通内容/).fill('390px 手机端会员详情补录催缴沟通（示例）');

      const saveCommBtn = mobileDialog.getByRole('button', { name: '保存沟通记录' });
      await saveCommBtn.scrollIntoViewIfNeeded();
      await expect(saveCommBtn).toBeVisible();
      const saveBtnBox = await saveCommBtn.boundingBox();
      expect(saveBtnBox).not.toBeNull();
      expect(saveBtnBox!.x).toBeGreaterThanOrEqual(0);
      expect(saveBtnBox!.x + saveBtnBox!.width).toBeLessThanOrEqual(390);
      expect(saveBtnBox!.y + saveBtnBox!.height).toBeLessThanOrEqual(844);

      await saveCommBtn.click();
      await expect(chairPage.getByRole('status')).toContainText('已登记催缴沟通');
      await expect(chairPage.getByText('390px 手机端会员详情补录催缴沟通（示例）')).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // 顺带验证 /stats 在 390×844 移动端同样零横向溢出
      await chairPage.goto('/stats');
      await expect(chairPage.getByTestId('title-ratio-card')).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);
    } finally {
      await chairContext.close();
      await presidentContext.close();
    }
  });
});
