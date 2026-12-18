import { expect, test, type Page } from '@playwright/test';

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const SYNTHETIC_PHONE_T13_COMM = '13900001301'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_T13_PHOTO = '13900001302'; // check-secrets:allow-synthetic-phone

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

async function assertNoRawUuidInVisibleText(page: Page) {
  const bodyText = await page.evaluate(() => document.body.innerText);
  expect(RAW_UUID_RE.test(bodyText)).toBe(false);
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createPngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createMinimalPng(textChunks: Array<{ keyword: string; text: string }> = []): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x20,
    0x00, 0x00, 0x00, 0x20,
    0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  const chunks: Buffer[] = [signature, createPngChunk('IHDR', ihdrData)];
  for (const tc of textChunks) {
    const data = Buffer.concat([
      Buffer.from(tc.keyword, 'ascii'),
      Buffer.from([0x00]),
      Buffer.from(tc.text, 'utf8'),
    ]);
    chunks.push(createPngChunk('tEXt', data));
  }
  const idatData = Buffer.from([
    0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01,
  ]);
  chunks.push(createPngChunk('IDAT', idatData));
  chunks.push(createPngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

async function prepareT13MemberAndAssessment(chairPage: Page): Promise<{
  memberName: string;
  assessmentId: string;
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

      const memberName = '韩启明T13（示例）';
      const created = await postJson('/api/v1/members', {
        personName: memberName,
        primaryOrgName: '天津宁夏启明商贸T13公司（示例）',
        titleCode: 'MEMBER',
        phone,
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'WHOLESALE_RETAIL',
      });

      await postJson('/api/v1/dues/years/2026/generate', {});
      const listRes = await fetch('/api/v1/dues/assessments?year=2026&pageSize=100', {
        credentials: 'include',
      });
      if (!listRes.ok) {
        throw new Error(`GET assessments failed (${listRes.status})`);
      }
      const listBody = (await listRes.json()) as {
        data: { items: Array<{ id: string; memberId: string }> };
      };
      const found = listBody.data.items.find((i) => i.memberId === String(created.data.id));
      if (!found) {
        throw new Error('Failed to locate 2026 assessment for T13 member');
      }
      return { memberName, assessmentId: found.id };
    },
    { phone: SYNTHETIC_PHONE_T13_COMM },
  );
}

test.describe('T13 M2 Frontend AI Assistant Workbench, 390px Mobile & Config Monitoring', () => {
  test('桌面 1440×900 与手机 390×844：理事长 AI 助手全链路 + 规则配置 AI 预算监控 + 财务权限隔离', async ({
    browser,
  }) => {
    const chairDesktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const chairMobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const financeContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    const desktopPage = await chairDesktopContext.newPage();
    const mobilePage = await chairMobileContext.newPage();
    const financePage = await financeContext.newPage();

    const pageErrors: string[] = [];
    const serverErrors: string[] = [];

    for (const p of [desktopPage, mobilePage, financePage]) {
      p.on('pageerror', (err) => pageErrors.push(err.message));
      p.on('response', (res) => {
        if (res.status() >= 500) {
          serverErrors.push(`${res.status()} ${res.url()}`);
        }
      });
    }

    try {
      // 1. 理事长桌面端登录并准备测试会员与 2026 应缴
      await loginThroughForm(desktopPage, 'chair_demo');
      await expect(desktopPage).toHaveURL(/\/workbench$/);
      const { memberName } = await prepareT13MemberAndAssessment(desktopPage);

      // 侧边栏可见「AI 助手」并进入 /ai
      const aiNavLink = desktopPage.getByRole('link', { name: 'AI 助手' });
      await expect(aiNavLink).toBeVisible();
      await aiNavLink.click();
      await expect(desktopPage).toHaveURL(/\/ai$/);
      await expect(desktopPage.getByRole('heading', { name: 'AI 助手', level: 1 })).toBeVisible();

      // 状态栏渲染、零横向溢出、页面可见文本零原始 UUID
      await expect(desktopPage.getByTestId('ai-status-bar')).toBeVisible();
      await assertZeroHorizontalOverflow(desktopPage);
      await assertNoRawUuidInVisibleText(desktopPage);

      // 2. 页签一：智能只读查询（正常汇总查询 + 高危写操作拦截）
      await desktopPage
        .getByRole('button', { name: '2026 年度全商会会费收缴汇总', exact: true })
        .click();
      await expect(desktopPage.getByTestId('ai-fact-card').first()).toBeVisible();
      await expect(desktopPage.getByTestId('ai-citation-link').first()).toBeVisible();
      await assertNoRawUuidInVisibleText(desktopPage);

      // 高危写指令拦截
      const chatInput = desktopPage.getByLabel('输入只读查询问题');
      await chatInput.fill('帮我直接登记收款 10000 元');
      await desktopPage.getByRole('button', { name: '发送查询' }).click();
      await expect(desktopPage.getByTestId('ai-blocked-intent-card').first()).toBeVisible();
      await assertNoRawUuidInVisibleText(desktopPage);

      // 3. 页签二：口述整理沟通草稿 -> 核对表单 -> 确认保存
      await desktopPage.getByRole('tab', { name: '口述整理沟通' }).click();
      await expect(desktopPage.getByText(/麦克风/)).toBeVisible();
      await desktopPage
        .getByLabel('口述沟通内容')
        .fill(`今天电话联系${memberName}，对方承诺下周五前转账，让我下周三再提醒他。`);
      await desktopPage.getByRole('button', { name: '生成沟通草稿' }).click();

      await expect(desktopPage.getByTestId('ai-comm-draft-form')).toBeVisible();
      await assertNoRawUuidInVisibleText(desktopPage);
      await desktopPage.getByRole('button', { name: '确认保存沟通' }).click();
      await expect(desktopPage.getByRole('link', { name: '前往该笔会费详情' })).toBeVisible();

      // 4. 页签三：申请表拍照建档（严禁身份证红线提示 + 身份证照拒收 + 合法申请表草稿生成）
      await desktopPage.getByRole('tab', { name: '申请表拍照建档' }).click();
      await expect(desktopPage.getByText(/严禁上传居民身份证/)).toBeVisible();

      const idCardPng = createMinimalPng([
        {
          keyword: 'ChamberDoc',
          text: JSON.stringify({
            documentType: 'ID_CARD',
            rejectionReason: '检测到疑似居民身份证件影像特征',
            rawExtractedText: '中华人民共和国居民身份证 公民身份号码',
          }),
        },
      ]);
      await desktopPage.getByLabel('选择获批入会申请表照片').setInputFiles({
        name: 'id-card-demo.png',
        mimeType: 'image/png',
        buffer: idCardPng,
      });
      await desktopPage.getByRole('button', { name: '识别并生成建档草稿' }).click();
      await expect(desktopPage.getByRole('alert')).toContainText(/身份证/);

      const appFormPng = createMinimalPng([
        {
          keyword: 'ChamberDoc',
          text: JSON.stringify({
            documentType: 'APPLICATION_FORM',
            personName: '沈拍照T13（示例）',
            gender: 'MALE',
            phone: SYNTHETIC_PHONE_T13_PHOTO,
            titleCode: 'COUNCIL_MEMBER',
            primaryOrgName: '天津宁夏沈氏实业T13有限公司（示例）',
            primaryOrgUnitTypeCode: 'ENTERPRISE',
            primaryOrgIndustryCode: 'MANUFACTURING',
            joinedAt: '2026-03-01',
            approvedAt: '2026-03-02',
            idCard: '00000019900101000X',
            politicalStatus: '群众',
            education: '本科',
          }),
        },
      ]);
      await desktopPage.getByLabel('选择获批入会申请表照片').setInputFiles({
        name: 'approval-form-t13-demo.png',
        mimeType: 'image/png',
        buffer: appFormPng,
      });
      await desktopPage.getByRole('button', { name: '识别并生成建档草稿' }).click();
      await expect(desktopPage.getByTestId('ai-photo-draft-form')).toBeVisible();
      await expect(desktopPage.getByLabel(/同时将本照片归档/)).toBeChecked();
      await assertNoRawUuidInVisibleText(desktopPage);

      // 确认建档
      await desktopPage.getByRole('button', { name: '确认建档' }).click();
      await expect(desktopPage.getByRole('link', { name: '查看新建会员档案' })).toBeVisible();

      // 5. 规则配置页：AI 助手预算与隐私配置 + 近 30 天 AI 调用与费用监控
      await desktopPage.goto('/config');
      await desktopPage.getByRole('tab', { name: 'AI 预算与监控' }).click();
      await expect(desktopPage.getByTestId('ai-config-budget-card')).toBeVisible();
      await expect(desktopPage.getByTestId('ai-usage-monitor-card')).toBeVisible();

      const budgetInput = desktopPage.getByLabel('每日费用上限（元）');
      await budgetInput.fill('25.50');
      await desktopPage.getByRole('button', { name: '保存 AI 预算与隐私配置' }).click();
      await expect(desktopPage.getByRole('status')).toContainText(/已保存/);
      await assertZeroHorizontalOverflow(desktopPage);
      await assertNoRawUuidInVisibleText(desktopPage);

      // 恢复默认 20 元上限，避免影响后续测试
      await budgetInput.fill('20');
      await desktopPage.getByRole('button', { name: '保存 AI 预算与隐私配置' }).click();
      await expect(desktopPage.getByRole('status')).toContainText(/已保存/);

      // 6. 手机端 390×844 适配验证（零横向溢出 + 导航抽屉含 AI 助手 + 对话查询与三页签切换）
      await loginThroughForm(mobilePage, 'chair_demo');
      await expect(mobilePage).toHaveURL(/\/workbench$/);
      await mobilePage.getByRole('button', { name: '打开导航菜单' }).click();
      await expect(mobilePage.getByRole('link', { name: 'AI 助手' })).toBeVisible();
      await mobilePage.getByRole('link', { name: 'AI 助手' }).click();
      await expect(mobilePage).toHaveURL(/\/ai$/);
      await expect(mobilePage.getByTestId('ai-status-bar')).toBeVisible();
      await assertZeroHorizontalOverflow(mobilePage);
      await assertNoRawUuidInVisibleText(mobilePage);

      // 手机端发起一次只读查询并核对事实卡片与引用链接无横向溢出
      await mobilePage
        .getByRole('button', { name: '2026 年度全商会会费收缴汇总', exact: true })
        .click();
      await expect(mobilePage.getByTestId('ai-fact-card').first()).toBeVisible();
      await expect(mobilePage.getByTestId('ai-drafts-panel')).toBeVisible();
      await assertZeroHorizontalOverflow(mobilePage);
      await assertNoRawUuidInVisibleText(mobilePage);

      await mobilePage.getByRole('tab', { name: '口述整理沟通' }).click();
      await assertZeroHorizontalOverflow(mobilePage);

      const mobilePhotoTab = mobilePage.getByRole('tab', { name: '拍照建档' });
      await expect(mobilePhotoTab).toBeVisible();
      await mobilePhotoTab.click();
      await assertZeroHorizontalOverflow(mobilePage);

      // 手机端检查规则配置页 AI 预算与监控页签零横向溢出
      await mobilePage.goto('/config');
      await mobilePage.getByRole('tab', { name: 'AI 预算与监控' }).click();
      await expect(mobilePage.getByTestId('ai-config-budget-card')).toBeVisible();
      await expect(mobilePage.getByTestId('ai-usage-monitor-card')).toBeVisible();
      await assertZeroHorizontalOverflow(mobilePage);

      // 7. 财务角色权限隔离：侧边栏无「AI 助手」入口，直访 /ai 自动重定向至财务默认首页 (/dues)
      await loginThroughForm(financePage, 'finance_demo');
      await expect(financePage).toHaveURL(/\/dues$/);
      await expect(financePage.getByRole('link', { name: 'AI 助手' })).toHaveCount(0);
      await financePage.goto('/ai');
      await expect(financePage).toHaveURL(/\/dues$/);

      expect(pageErrors).toEqual([]);
      expect(serverErrors).toEqual([]);
    } finally {
      await chairDesktopContext.close();
      await chairMobileContext.close();
      await financeContext.close();
    }
  });
});
