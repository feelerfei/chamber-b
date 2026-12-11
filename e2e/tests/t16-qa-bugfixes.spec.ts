import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const A01_FIXTURE_PATH = path.resolve(__dirname, '../../fixtures/a01-sample-members.xlsx');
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

test.describe('T16 QA Bugfixes E2E Regression (1280×800 / 1440×900 / 390×844)', () => {
  test('BUG-01 & BUG-14(tabpanel): /ai safely renders Markdown tables/lists/headings, blocks XSS, and exposes full tabpanel ARIA semantics', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);

      await page.goto('/ai');
      await expect(page.getByRole('heading', { name: 'AI 助手', level: 1 })).toBeVisible();

      // BUG-14: 校验三大页签 role="tab" <-> role="tabpanel" 双向绑定
      const chatTab = page.getByRole('tab', { name: '智能只读查询' });
      const commTab = page.getByRole('tab', { name: '口述整理沟通' });
      const photoTab = page.getByRole('tab', { name: /申请表拍照建档|拍照建档/ });

      await expect(chatTab).toHaveAttribute('aria-controls', 'ai-tabpanel-chat');
      await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'ai-tabpanel-chat');
      await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'ai-tab-chat');

      await commTab.click();
      await expect(commTab).toHaveAttribute('aria-controls', 'ai-tabpanel-comm-draft');
      await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'ai-tabpanel-comm-draft');
      await expect(page.getByRole('tabpanel')).toHaveAttribute(
        'aria-labelledby',
        'ai-tab-comm-draft',
      );

      await photoTab.click();
      await expect(photoTab).toHaveAttribute('aria-controls', 'ai-tabpanel-photo-draft');
      await expect(page.getByRole('tabpanel')).toHaveAttribute('id', 'ai-tabpanel-photo-draft');
      await expect(page.getByRole('tabpanel')).toHaveAttribute(
        'aria-labelledby',
        'ai-tab-photo-draft',
      );

      // 切回只读查询，通过 route 响应真实格式 Markdown + XSS 试探串，验证安全 JSX 渲染与防 XSS
      await chatTab.click();
      await page.route('**/api/v1/ai/chat', async (route) => {
        const now = new Date().toISOString();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              conversation: {
                id: '11111111-1111-4111-8111-111111111111',
                title: '2026年应收实收和逾期汇总',
                createdAt: now,
                updatedAt: now,
              },
              userMessage: {
                id: '22222222-2222-4222-8222-222222222222',
                conversationId: '11111111-1111-4111-8111-111111111111',
                role: 'USER',
                content: '2026年应收实收和逾期汇总',
                toolCalls: null,
                factCards: null,
                citations: null,
                numericCheck: null,
                isBlockedIntent: false,
                createdAt: now,
              },
              assistantMessage: {
                id: '33333333-3333-4333-8333-333333333333',
                conversationId: '11111111-1111-4111-8111-111111111111',
                role: 'ASSISTANT',
                content: [
                  '## 2026 年度会费汇总',
                  '- 应收总额：**¥100,000.00**',
                  '- 原始文本防 XSS：<script>window.__t16Xss=1</script><img src=x onerror="window.__t16Xss=2">',
                  '',
                  '| 指标 | 金额 |',
                  '| --- | ---: |',
                  '| 应收总额 | ¥100,000.00 |',
                  '| 逾期未收 | ¥10,000.00 |',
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

      await page.getByLabel('输入只读查询问题').fill('2026年应收实收和逾期汇总');
      await page.getByRole('button', { name: '发送查询' }).click();

      const mdBox = page.getByTestId('ai-safe-markdown').last();
      await expect(mdBox).toBeVisible();
      await expect(mdBox.locator('h2')).toHaveText('2026 年度会费汇总');
      await expect(mdBox.locator('strong')).toContainText('¥100,000.00');
      await expect(mdBox.locator('table')).toBeVisible();
      await expect(mdBox.locator('ul li')).toHaveCount(2);
      // 严禁存在真实 script / img DOM 节点，且 XSS 变量未执行
      await expect(mdBox.locator('script')).toHaveCount(0);
      await expect(mdBox.locator('img')).toHaveCount(0);
      const xssTriggered = await page.evaluate(
        () => Boolean((window as unknown as { __t16Xss?: number }).__t16Xss),
      );
      expect(xssTriggered).toBe(false);

      // 390×844 下表格外层可独立横滚且整页零横向溢出
      await page.setViewportSize({ width: 390, height: 844 });
      await assertZeroHorizontalOverflow(page);
    } finally {
      await context.close();
    }
  });

  test('BUG-04, BUG-05, BUG-06, BUG-11, BUG-13, BUG-14, S-01: navigation drawer, audit filters/layout, dues default year, inline form validations, and self-disable guard', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 634, height: 765 } });
    const page = await context.newPage();

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);

      // BUG-06: 窄屏打开抽屉 -> 直接放大视口至 1280×800 -> 抽屉自动关闭，遮罩不残留拦截点击
      await page.getByRole('button', { name: '打开导航菜单' }).click();
      await expect(page.getByRole('button', { name: '关闭菜单' })).toBeVisible();

      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByRole('button', { name: '关闭菜单' })).toHaveCount(0);
      // BUG-13: 1280×800 下固定左侧导航直接可见，汉堡菜单隐藏
      await expect(page.locator('aside').first()).toBeVisible();
      await expect(page.getByRole('button', { name: '打开导航菜单' })).toBeHidden();
      await assertZeroHorizontalOverflow(page);

      // BUG-14: 顶栏修改密码与退出登录按钮具明确无障碍标签
      await expect(page.getByRole('button', { name: '修改密码' })).toHaveAttribute(
        'title',
        '修改密码',
      );
      await expect(page.getByRole('button', { name: '退出登录' })).toHaveAttribute(
        'title',
        '退出登录',
      );

      // BUG-14: 工作台沟通登记弹窗未来日期应展示统一中文红字行内提示（非原生浏览器英文气泡）
      const commBtn = page.getByRole('button', { name: '登记沟通' }).first();
      if (await commBtn.isVisible().catch(() => false)) {
        await commBtn.click();
        const commDialog = page.getByRole('dialog');
        await expect(commDialog).toBeVisible();
        await commDialog.getByLabel(/沟通日期/).fill('2099-12-31');
        await commDialog.getByLabel(/沟通内容/).fill('测试未来沟通日拦截（示例）');
        await commDialog.getByRole('button', { name: '保存沟通记录' }).click();
        await expect(commDialog.getByRole('alert')).toContainText('沟通日期不能晚于今天');
        await commDialog.getByRole('button', { name: '取消' }).click();
      }

      // BUG-05: /dues 批量生成年度应缴弹窗默认年份为当前自然年（如 2026），不再默认选未配置的 2028
      await page.goto('/dues');
      await expect(page.getByRole('heading', { name: '会费台账', level: 1 })).toBeVisible();
      await page.getByRole('button', { name: '批量生成年度应缴' }).click();
      const genDialog = page.getByRole('dialog');
      const yearInputValue = await genDialog.getByLabel(/目标会费年度/).inputValue();
      const currentShanghaiYear = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
      }).format(new Date());
      expect(yearInputValue).toBe(currentShanghaiYear);
      await expect(genDialog).toContainText(`将采用 ${currentShanghaiYear} 年度生效规则`);
      await genDialog.getByRole('button', { name: '取消' }).click();

      // BUG-14: 会费详情页登记收款弹窗未来日期统一中文红字行内提示
      const firstDuesDetailLink = page.getByRole('link', { name: '查看详情' }).first();
      if (await firstDuesDetailLink.isVisible().catch(() => false)) {
        await firstDuesDetailLink.click();
        const payBtn = page.getByRole('button', { name: '登记收款' });
        if (await payBtn.isVisible().catch(() => false)) {
          await payBtn.click();
          const payDialog = page.getByRole('dialog');
          await payDialog.getByLabel(/本次收款金额/).fill('100');
          await payDialog.getByLabel(/到账日期/).fill('2099-12-31');
          await payDialog.getByRole('button', { name: '确认登记收款' }).click();
          await expect(payDialog.getByRole('alert')).toContainText('到账日期不能晚于今天');
          await payDialog.getByRole('button', { name: '取消' }).click();
        }
      }

      // BUG-04 & BUG-11: /admin/audit-logs 筛选下拉补全全部业务动作 & 「展开」按钮单行横向不折行
      await page.goto('/admin/audit-logs');
      await expect(page.getByRole('heading', { name: '系统变更审计', level: 1 })).toBeVisible();
      const actionOptions = await page
        .getByLabel('动作类型')
        .locator('option')
        .evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
      expect(actionOptions.length).toBeGreaterThanOrEqual(40);
      expect(actionOptions).toContain('MEMBER_CREATED');
      expect(actionOptions).toContain('DUES_PAYMENT_RECORDED');
      expect(actionOptions).toContain('DUES_PAYMENT_VOIDED');
      expect(actionOptions).toContain('DUES_LEDGER_EXPORTED');
      expect(actionOptions).toContain('DUES_COMMUNICATION_RECORDED');
      expect(actionOptions).toContain('AI_ID_CARD_PHOTO_REJECTED');

      const targetOptions = await page
        .getByLabel('对象类型')
        .locator('option')
        .evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
      expect(targetOptions).toContain('AI_ASSISTANT');
      expect(targetOptions).toContain('AI_DRAFT');
      expect(targetOptions).toContain('DUES_COMMUNICATION');
      expect(targetOptions).toContain('IMPORT_BATCH');

      // BUG-11: 检查桌面端「展开」按钮高度为单行（不竖排折行）
      const expandBtn = page.locator('table').getByRole('button', { name: '展开' }).first();
      await expect(expandBtn).toBeVisible();
      const expandBox = await expandBtn.boundingBox();
      expect(expandBox).not.toBeNull();
      expect(expandBox!.height).toBeLessThanOrEqual(36);

      // 在 1440×900 复核同样单行
      await page.setViewportSize({ width: 1440, height: 900 });
      const expandBox1440 = await expandBtn.boundingBox();
      expect(expandBox1440).not.toBeNull();
      expect(expandBox1440!.height).toBeLessThanOrEqual(36);

      // S-01: /admin/users 当前登录管理员行「停用」按钮置灰禁用并附 title 提示
      await page.goto('/admin/users');
      const chairRow = page.getByTestId('user-row-chair_demo');
      const disableSelfBtn = chairRow.getByRole('button', { name: '停用' });
      await expect(disableSelfBtn).toBeDisabled();
      await expect(disableSelfBtn).toHaveAttribute('title', '不可停用当前登录的管理员账号');
    } finally {
      await context.close();
    }
  });

  test('BUG-07, BUG-08, BUG-10, BUG-13, BUG-14(status modal), S-02: rawIndustry mobile parity, qualification date autofill, imports/config responsive views, and read-only dues subtitle', async ({
    browser,
  }) => {
    const chairCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const presidentCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const chairPage = await chairCtx.newPage();
    const presidentPage = await presidentCtx.newPage();

    try {
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);

      // BUG-08 & BUG-14: 进入会员详情页，测试会籍状态变更空原因红字行内提示 + 资格核验日期自动回填
      await chairPage.goto('/members');
      await assertZeroHorizontalOverflow(chairPage);

      // BUG-13: 1280×800 下 /members 表格「查看详情」单行不折行
      const firstDetailBtn = chairPage.locator('table').getByRole('link', { name: '查看详情' }).first();
      await expect(firstDetailBtn).toBeVisible();
      const detailBtnBox = await firstDetailBtn.boundingBox();
      expect(detailBtnBox).not.toBeNull();
      expect(detailBtnBox!.height).toBeLessThanOrEqual(36);

      await firstDetailBtn.click();
      await expect(chairPage.getByRole('button', { name: '变更会籍状态' })).toBeVisible();

      // BUG-14: 会籍状态变更弹窗空原因提交 -> 统一中文红字行内校验提示
      await chairPage.getByRole('button', { name: '变更会籍状态' }).click();
      const statusDialog = chairPage.getByRole('dialog');
      await statusDialog.getByRole('button', { name: '确认变更' }).click();
      await expect(statusDialog.getByRole('alert')).toContainText('请填写变更原因');
      await statusDialog.getByRole('button', { name: '取消' }).click();

      // BUG-08: 更新入会资格为「已核实」清空日期保存 -> 后端自动回填今日北京时间日期，不再显示「核验日期：—」
      const nxCard = chairPage.getByTestId('qual-card-NINGXIA_ORIGIN');
      await nxCard.getByRole('button', { name: '更新核验' }).click();
      const qualDialog = chairPage.getByRole('dialog');
      await qualDialog.getByLabel('核验结果').selectOption('VERIFIED');
      const todayShanghai = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      // 清空后提交，验证后端保底自动回填今日
      await qualDialog.getByLabel('核验日期').fill('');
      await qualDialog.getByLabel('核验依据与说明').fill('T16 E2E 核验依据（示例）');
      await qualDialog.getByRole('button', { name: '保存核验' }).click();
      await expect(nxCard).toContainText(`核验日期：${todayShanghai}`);

      // BUG-10 & BUG-13: /imports 等待历史批次加载，若尚无记录再上传预检，并在 1280×800 与 390×844 验证历史批次排版
      await chairPage.goto('/imports');
      await expect(chairPage.getByRole('heading', { name: '历史导入批次记录' })).toBeVisible();
      await expect(chairPage.getByText('正在加载历史导入批次...')).toHaveCount(0);

      const existingHistoryBtn = chairPage.getByRole('button', { name: '查看原始行' }).first();
      if (!(await existingHistoryBtn.isVisible().catch(() => false))) {
        await chairPage.locator('#import-xlsx-input').setInputFiles(A01_FIXTURE_PATH);
        await chairPage.getByRole('button', { name: '上传并预检' }).click();
        await expect(chairPage.getByTestId('sensitive-warning-banner')).toBeVisible();
      }

      // 1280×800 桌面表格：表头「已忽略敏感列」与值「手机号」水平单行不竖排，文件名左对齐且具 title 属性
      const sensitiveHeader = chairPage
        .locator('table th')
        .filter({ hasText: '已忽略敏感列' })
        .first();
      await expect(sensitiveHeader).toBeVisible();
      const sensitiveHeaderBox = await sensitiveHeader.boundingBox();
      expect(sensitiveHeaderBox).not.toBeNull();
      expect(sensitiveHeaderBox!.height).toBeLessThanOrEqual(42);
      const filenameCellDiv = chairPage.locator('table td div[title]').first();
      await expect(filenameCellDiv).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // 390×844 移动端：/imports 历史批次切换卡片视图且零横向溢出
      await chairPage.setViewportSize({ width: 390, height: 844 });
      await expect(chairPage.getByTestId('imports-history-mobile-cards')).toBeVisible();
      await expect(
        chairPage.getByTestId('imports-history-mobile-cards').getByRole('button', { name: '查看原始行' }).first(),
      ).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // BUG-07: 390×844 移动端 /members 卡片展示非标准原始行业文本（若存在 rawIndustryText 会员）
      await chairPage.goto('/members');
      await assertZeroHorizontalOverflow(chairPage);
      // 检查是否已存在 rawIndustryText 会员（如邓启航（示例）），验证移动端卡片展示原始行业文本
      await chairPage.getByLabel('搜索主单位名称或会员姓名').fill('邓启航');
      await chairPage.getByRole('button', { name: '查询' }).click();
      const dengCard = chairPage.locator('a').filter({ hasText: '邓启航' }).first();
      if (await dengCard.isVisible().catch(() => false)) {
        await expect(dengCard).not.toContainText('行业待补');
        await expect(dengCard).toContainText('待归类');
      }

      // BUG-09 & BUG-13: 390×844 下 /config -> AI 预算与监控展示移动端卡片视图且零横向溢出
      await chairPage.goto('/config');
      await chairPage.getByRole('tab', { name: /AI 预算与监控/ }).click();
      await expect(chairPage.getByTestId('ai-usage-today-card')).toBeVisible();
      await expect(chairPage.getByTestId('ai-usage-today-card')).toContainText('今日成功调用');
      await expect(chairPage.getByTestId('ai-usage-today-card')).toContainText('今日估算费用（全量）');
      await assertZeroHorizontalOverflow(chairPage);

      // BUG-14: 390×844 下顶栏纯图标修改密码按钮仍可按无障碍名称定位
      await expect(chairPage.getByRole('button', { name: '修改密码' })).toBeVisible();

      // S-02: 会长只读访问 /dues 时展示只读副标题
      await loginThroughForm(presidentPage, 'president_demo');
      await expect(presidentPage).toHaveURL(/\/stats$/);
      await presidentPage.goto('/dues');
      await expect(
        presidentPage.getByText('只读查阅全商会年度会费应缴与收缴明细，支持点击进入详情追溯'),
      ).toBeVisible();
    } finally {
      await chairCtx.close();
      await presidentCtx.close();
    }
  });
});
