import { expect, test, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const E2E_SYNTHETIC_PHONE = '13800009001'; // check-secrets:allow-synthetic-phone

async function loginThroughForm(page: Page, username: string, password: string = DEMO_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('登录密码').fill(password);
  await page.getByRole('button', { name: '登录系统' }).click();
}

async function buildE2eA01Workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('A01验收名单（示例）');

  ws.addRow(['序号', '姓名', '职务', '单位名称', '行业', '单位类型', '备注', '手机号']);
  // Row 2: 会长
  ws.addRow([1, '贺兰山（示例）', '会长', '天津贺兰青（示例）科技有限公司', '互联网', '工商企业', '主档案（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 3: 副会长（银行非企业）
  ws.addRow([2, '黄河岸（示例）', '副会长', '宁夏商业银行天津滨海支行（示例）', '银行', '银行', '非企业银行（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 4: 理事（律所非企业 + 行业同义词）
  ws.addRow([3, '六盘云（示例）', '理事', '天津六盘（示例）律师事务所', '律所', '律所', '非企业律所（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 5: 会员（餐饮同义词）
  ws.addRow([4, '沙坡风（示例）', '会员', '天津沙坡（示例）大饭店有限公司', '餐饮业', '工商企业', '', E2E_SYNTHETIC_PHONE]);
  // Row 6: 无职务 + 行业空白（DEC-01 允许）
  ws.addRow([5, '青铜水（示例）', '', '天津青铜（示例）商贸有限公司', '', '', '空白行业与职务（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 7: 空行（自动跳过）
  ws.addRow(['', '', '', '', '', '', '', E2E_SYNTHETIC_PHONE]);
  // Row 8: 错误行（缺单位名称）
  ws.addRow([6, '缺单位陈（示例）', '会员', '', '制造业', '工商企业', 'E2E缺单位原备注（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 9: 错误行（非标准职务「副秘书长」）
  ws.addRow([7, '错职务刘（示例）', '副秘书长', '天津错职务（示例）有限公司', '商贸', '工商企业', 'E2E副秘书长原备注（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 10: 文件内完全重复行（重复第 2 行）
  ws.addRow([8, '贺兰山（示例）', '会长', '天津贺兰青（示例）科技有限公司', '互联网', '工商企业', '重复录入（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 11: 疑似重复单位（去后缀一致匹配第 2 行「天津贺兰青（示例）科技有限公司」）
  ws.addRow([9, '镇北堡（示例）', '会员', '天津贺兰青（示例）科技有限责任公司', '互联网', '工商企业', '去后缀相似（示例）', E2E_SYNTHETIC_PHONE]);
  // Row 12: 同名不同单位（匹配第 2 行「贺兰山（示例）」-> 选「是同一人挂为关联单位」）
  ws.addRow([10, '贺兰山（示例）', '会长', '天津贺兰青（示例）投资有限公司', '投资', '工商企业', '名下第二家单位（示例）', E2E_SYNTHETIC_PHONE]);

  const raw = await wb.xlsx.writeBuffer();
  return Buffer.from(raw);
}

test.describe('T4 E2E Smoke Tests (A01 Excel Two-Step Import, Sensitive Shielding, Conflict Resolution & Duplicate Block)', () => {
  test('理事长走通 A01 上传预检 → 敏感列脱敏提示 → 裁决全部冲突（含同名同一人） → 确认入库 → 历史错误原始行回溯 → 同文件复传拦截；会长无权访问', async ({
    browser,
  }) => {
    const chairContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const presidentContext = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const chairPage = await chairContext.newPage();
    const presidentPage = await presidentContext.newPage();

    try {
      const a01Buffer = await buildE2eA01Workbook();

      // 1. 理事长登录并进入 /imports
      await loginThroughForm(chairPage, 'chair_demo');
      await expect(chairPage).toHaveURL(/\/workbench$/);
      await chairPage.getByRole('link', { name: '名单导入' }).click();
      await expect(chairPage).toHaveURL(/\/imports$/);

      // 2. 上传 .xlsx 执行预检
      await chairPage.locator('#import-xlsx-input').setInputFiles({
        name: 'E2E_A01测试名单（示例）.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: a01Buffer,
      });
      await chairPage.getByRole('button', { name: '上传并预检' }).click();

      // 3. 验证敏感列脱敏告警横幅与页面绝不含测试手机号
      const warningBanner = chairPage.getByTestId('sensitive-warning-banner');
      await expect(warningBanner).toBeVisible();
      await expect(warningBanner).toContainText('以下列已忽略，请脱敏后再上传：手机号');
      const pageBodyText = await chairPage.locator('body').innerText();
      expect(pageBodyText).not.toContain(E2E_SYNTHETIC_PHONE);

      // 4. 未裁决完毕时「确认导入」按钮处于禁用状态
      const confirmBtn = chairPage.getByRole('button', { name: '确认导入' });
      await expect(confirmBtn).toBeDisabled();

      // 5. 逐行裁决全部 3 条待裁决行（第 10 行重复跳过、第 11 行归属已有单位、第 12 行同名选是同一人挂为关联单位）
      await chairPage.getByRole('tab', { name: /待裁决/ }).click();

      await chairPage.getByLabel('第 10 行裁决').selectOption('SKIP');
      await chairPage.getByLabel('第 11 行裁决').selectOption('USE_EXISTING_ORG|ROW|2');
      await chairPage.getByLabel('第 12 行裁决').selectOption('ATTACH_AS_AFFILIATED_ORG|ROW|2');

      // 保存全部裁决
      await chairPage.getByRole('button', { name: /保存裁决/ }).click();
      await expect(chairPage.getByRole('status')).toContainText('全部待裁决行已保存');

      // 裁决全部保存后「确认导入」按钮启用
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();

      // 6. 验证事务确认成功摘要（新建 6 名会员[行 2,3,4,5,6,11]、挂接关联单位 1 家[行 12]、跳过 1 行[行 10]、错误跳过 2 行[行 8,9]）
      const resultSummary = chairPage.getByTestId('confirm-result-summary');
      await expect(resultSummary).toBeVisible();
      await expect(resultSummary).toContainText('新建会员 6 名');
      await expect(resultSummary).toContainText('挂接关联单位 1 家');
      await expect(resultSummary).toContainText('跳过 1 行');
      await expect(resultSummary).toContainText('错误跳过 2 行');

      // 7. 核验历史导入批次列表与「查看原始行」弹窗中的错误行原始信息
      await chairPage.getByRole('button', { name: '查看原始行' }).first().click();
      const modal = chairPage.getByRole('dialog');
      await expect(modal).toBeVisible();
      await modal.getByRole('button', { name: /错误行 \(2\)/ }).click();
      await expect(modal).toContainText('副秘书长');
      await expect(modal).toContainText('E2E缺单位原备注（示例）');
      await expect(modal).toContainText('E2E副秘书长原备注（示例）');
      const modalText = await modal.innerText();
      expect(modalText).not.toContain(E2E_SYNTHETIC_PHONE);
      await modal.getByRole('button', { name: '关闭弹窗' }).click();

      // 8. 同一份文件再次上传，必须被 SHA-256 指纹拦截并展示历史冲突提示
      await chairPage.locator('#import-xlsx-input').setInputFiles({
        name: 'E2E_A01测试名单（示例）.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: a01Buffer,
      });
      await chairPage.getByRole('button', { name: '上传并预检' }).click();
      await expect(chairPage.getByRole('alert').first()).toContainText('检测到重复文件，已拦截重复导入');
      await expect(chairPage.getByRole('button', { name: '查看该历史导入批次' })).toBeVisible();

      // 9. 前往会员名册验证「贺兰山（示例）」仅建 1 个会籍，且详情中挂有 1 主单位 + 1 关联单位
      await chairPage.getByRole('link', { name: '前往会员名册查看' }).click();
      await expect(chairPage).toHaveURL(/\/members$/);
      const searchBox = chairPage.getByPlaceholder(/搜索/);
      await searchBox.fill('贺兰山（示例）');
      await searchBox.press('Enter');
      await expect(chairPage.locator('tbody tr')).toHaveCount(1);
      await expect(chairPage.locator('tbody tr').first()).toContainText('另有 1 家关联单位');
      await chairPage.locator('tbody tr').first().getByRole('link', { name: '贺兰山（示例）' }).click();
      await expect(chairPage).toHaveURL(/\/members\/[0-9a-f-]+$/);
      await expect(chairPage.getByText('天津贺兰青（示例）科技有限公司').first()).toBeVisible();
      await expect(chairPage.getByText('天津贺兰青（示例）投资有限公司').first()).toBeVisible();

      // 10. 会长登录验证：导航无「名单导入」入口，访问 /imports 自动重定向且直接调 API 返回 403
      await loginThroughForm(presidentPage, 'president_demo');
      await expect(presidentPage).toHaveURL(/\/stats$/);
      await expect(presidentPage.getByRole('link', { name: '名单导入' })).toHaveCount(0);
      await presidentPage.goto('/imports');
      await expect(presidentPage).toHaveURL(/\/stats$/);

      const presidentApiStatus = await presidentPage.evaluate(async () => {
        const res = await fetch('/api/v1/imports/members', { credentials: 'include' });
        return res.status;
      });
      expect(presidentApiStatus).toBe(403);
    } finally {
      await chairContext.close();
      await presidentContext.close();
    }
  });
});
