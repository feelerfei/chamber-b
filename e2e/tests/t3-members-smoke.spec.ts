import { expect, test, type Page } from '@playwright/test';

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const SYNTHETIC_PHONE = '13800005678'; // check-secrets:allow-synthetic-phone

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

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

test.describe('T3 E2E Smoke Tests (Members Archive, Approval Versions, A07 President Read-Only, A10 390px Mobile)', () => {
  test('理事长完成建档、资格核验、职务调整、签批替换与字典配置；会长只读无手机号；390×844 零横向溢出且弹窗按钮完整可点', async ({
    browser,
  }) => {
    const chairContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const presidentContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const chairPage = await chairContext.newPage();
    const presidentPage = await presidentContext.newPage();

    try {
      // 1. 理事长登录并进入 /members
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);

      await chairPage.getByRole('link', { name: '会员名册' }).click();
      await expect(chairPage).toHaveURL(/\/members$/);

      // 2. 新建会员（含虚构手机号与初始职务）
      await chairPage.getByRole('button', { name: '新增会员' }).click();
      const createDialog = chairPage.getByRole('dialog');
      await createDialog.getByLabel(/会员姓名/).fill('林塞上（示例）');
      await createDialog.getByLabel(/主单位名称/).fill('天津宁夏科技发展有限公司（示例）');
      await createDialog.getByLabel('手机号').fill(SYNTHETIC_PHONE);
      await createDialog.getByLabel('在任商会职务').selectOption('COUNCIL_MEMBER');
      await createDialog.getByRole('button', { name: '确认建档' }).click();

      // 自动跳转到会员详情页 /members/:id
      await expect(chairPage).toHaveURL(/\/members\/[0-9a-f-]+$/);
      const memberDetailUrl = chairPage.url();

      await expect(
        chairPage.getByRole('heading', { name: '林塞上（示例）', exact: true }),
      ).toBeVisible();
      await expect(chairPage.getByText(SYNTHETIC_PHONE).first()).toBeVisible();

      // 3. 独立核验「本人是宁夏人」资格
      const nxCard = chairPage.getByTestId('qual-card-NINGXIA_ORIGIN');
      await nxCard.getByRole('button', { name: '更新核验' }).click();
      await chairPage.getByLabel('核验结果').selectOption('VERIFIED');
      await chairPage.getByLabel('核验依据与说明').fill('核验银川籍贯材料（示例）');
      await chairPage.getByRole('button', { name: '保存核验' }).click();
      await expect(nxCard.getByText('已核实')).toBeVisible();

      // 4. 调整职务：理事 → 副会长（历史任期保留理事）
      await chairPage.getByRole('button', { name: '调整职务' }).click();
      await chairPage.getByLabel('目标在任职务').selectOption('VICE_PRESIDENT');
      await chairPage.getByLabel('职务变动说明').fill('理事会换届调整（示例）');
      await chairPage.getByRole('button', { name: '确认调整' }).click();
      await expect(chairPage.getByText('当前在任')).toBeVisible();
      await expect(chairPage.getByText('历史任期')).toBeVisible();

      // 5. 上传签批文件 v1（JPEG），再替换为 v2（PNG），历史版本完整保留
      await chairPage.getByRole('button', { name: '上传签批文件' }).click();
      await chairPage.locator('input[type="file"]').setInputFiles({
        name: '签批首版（示例）.jpg',
        mimeType: 'image/jpeg',
        buffer: VALID_JPEG,
      });
      await chairPage.getByLabel('归档备注').fill('首次归档（示例）');
      await chairPage.getByRole('button', { name: '确认上传归档' }).click();
      await expect(
        chairPage.getByText('签批首版（示例）.jpg', { exact: true }),
      ).toBeVisible();

      await chairPage.getByRole('button', { name: '替换签批文件' }).click();
      await chairPage.locator('input[type="file"]').setInputFiles({
        name: '签批补章版（示例）.png',
        mimeType: 'image/png',
        buffer: VALID_PNG,
      });
      await chairPage.getByLabel('归档备注').fill('补盖公章替换（示例）');
      await chairPage.getByRole('button', { name: '确认上传归档' }).click();
      await expect(
        chairPage.getByText('签批补章版（示例）.png', { exact: true }),
      ).toBeVisible();

      // 展开历史签批版本，确认首版仍保留并可下载
      await chairPage.getByRole('button', { name: /历史签批版本/ }).click();
      await expect(
        chairPage.getByText('签批首版（示例）.jpg', { exact: true }),
      ).toBeVisible();
      const historyHref = await chairPage
        .getByRole('link', { name: '下载历史版' })
        .first()
        .getAttribute('href');
      expect(historyHref).toMatch(/^\/api\/v1\/attachments\/[0-9a-f-]+\/download$/);

      const downloadStatus = await chairPage.evaluate(async (url) => {
        const res = await fetch(url!, { credentials: 'include' });
        return { status: res.status, contentType: res.headers.get('content-type') };
      }, historyHref);
      expect(downloadStatus.status).toBe(200);
      expect(downloadStatus.contentType).toBe('image/jpeg');

      // 6. 验证 /config 字典与系统参数页
      await chairPage.getByRole('link', { name: '规则配置' }).click();
      await expect(chairPage).toHaveURL(/\/config$/);
      await chairPage.getByRole('tab', { name: '行业与同义词' }).click();
      await expect(chairPage.locator('input[value="餐饮住宿"]')).toBeVisible();
      await chairPage.getByRole('tab', { name: '系统参数' }).click();
      await chairPage.getByRole('button', { name: '保存系统参数' }).click();
      await expect(chairPage.getByRole('status')).toContainText('已保存系统参数配置');

      // 7. A07: 会长登录 -> 只读查看名册与详情，彻底无手机号与写按钮
      await loginThroughForm(presidentPage, 'president_demo');
      await expect(presidentPage).toHaveURL(/\/stats$/);
      await presidentPage.getByRole('link', { name: '会员名册' }).click();
      await expect(presidentPage).toHaveURL(/\/members$/);

      await expect(presidentPage.locator('table').getByText('林塞上（示例）')).toBeVisible();
      await expect(presidentPage.getByRole('button', { name: '新增会员' })).toHaveCount(0);
      const listPageText = await presidentPage.locator('body').innerText();
      expect(listPageText).not.toContain(SYNTHETIC_PHONE);
      expect(listPageText).not.toContain('手机号');

      await presidentPage.goto(memberDetailUrl);
      await expect(
        presidentPage.getByRole('heading', { name: '林塞上（示例）', exact: true }),
      ).toBeVisible();
      await expect(presidentPage.getByRole('button', { name: '编辑基本档案' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '调整职务' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '变更会籍状态' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '替换签批文件' })).toHaveCount(0);
      await expect(presidentPage.getByRole('button', { name: '更新核验' })).toHaveCount(0);

      const detailPageText = await presidentPage.locator('body').innerText();
      expect(detailPageText).not.toContain(SYNTHETIC_PHONE);
      expect(detailPageText).not.toContain('手机号');

      // 直接核查接口 JSON 绝无 phone 键
      const memberId = memberDetailUrl.split('/').pop()!;
      const rawApiText = await presidentPage.evaluate(async (id) => {
        const res = await fetch(`/api/v1/members/${id}`, { credentials: 'include' });
        return res.text();
      }, memberId);
      expect(rawApiText).not.toContain('"phone"');
      expect(rawApiText).not.toContain(SYNTHETIC_PHONE);

      // 8. A10: 390×844 手机视口验证 /members、/members/:id 与弹窗按钮零横向溢出且完整可点
      await chairPage.setViewportSize({ width: 390, height: 844 });

      await chairPage.goto('/members');
      await expect(chairPage.getByText('林塞上（示例）').filter({ visible: true })).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      // 手机视口打开新增会员弹窗并校验按钮在视口内完整可见可点
      await chairPage.getByRole('button', { name: '新增会员' }).click();
      const createSubmitBtn = chairPage.getByRole('button', { name: '确认建档' });
      await createSubmitBtn.scrollIntoViewIfNeeded();
      await expect(createSubmitBtn).toBeVisible();
      const createBtnBox = await createSubmitBtn.boundingBox();
      expect(createBtnBox).not.toBeNull();
      expect(createBtnBox!.x).toBeGreaterThanOrEqual(0);
      expect(createBtnBox!.x + createBtnBox!.width).toBeLessThanOrEqual(390);
      expect(createBtnBox!.y + createBtnBox!.height).toBeLessThanOrEqual(844);
      await chairPage.getByRole('button', { name: '取消' }).click();

      // 手机视口检查 /members/:id 零横向溢出，并实际操作“变更会籍状态”弹窗提交
      await chairPage.goto(memberDetailUrl);
      await expect(
        chairPage.getByRole('heading', { name: '林塞上（示例）', exact: true }),
      ).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);

      await chairPage.getByRole('button', { name: '变更会籍状态' }).click();
      const confirmStatusBtn = chairPage.getByRole('button', { name: '确认变更' });
      await expect(confirmStatusBtn).toBeVisible();
      const statusBtnBox = await confirmStatusBtn.boundingBox();
      expect(statusBtnBox).not.toBeNull();
      expect(statusBtnBox!.x).toBeGreaterThanOrEqual(0);
      expect(statusBtnBox!.x + statusBtnBox!.width).toBeLessThanOrEqual(390);
      expect(statusBtnBox!.y + statusBtnBox!.height).toBeLessThanOrEqual(844);

      await chairPage.getByLabel(/变更原因/).fill('390px 手机端待核实复查（示例）');
      await confirmStatusBtn.click();
      await expect(chairPage.getByRole('status')).toContainText('会籍状态已变更为「待核实」');
      await assertZeroHorizontalOverflow(chairPage);

      // 手机视口检查 /config 零横向溢出
      await chairPage.goto('/config');
      await expect(chairPage.getByRole('tab', { name: '单位类型' })).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage);
    } finally {
      await chairContext.close();
      await presidentContext.close();
    }
  });
});
