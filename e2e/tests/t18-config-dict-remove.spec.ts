import { expect, test, type Locator, type Page } from '@playwright/test';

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

async function assertSingleLineControl(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  // 单行按钮或勾选标签（text-xs）高度应显著小于双行竖排折行高度
  expect(box!.height).toBeLessThanOrEqual(40);
}

test.describe('T18 BUG-17: /config dictionary unsaved new row removal', () => {
  test('UNIT_TYPE & INDUSTRY: persisted rows have no remove button; unsaved new rows can be removed without losing edits or blocking save; 0px overflow on 1280x800 & 390x844', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    try {
      await loginThroughForm(page, 'chair_demo');
      await expect(page).toHaveURL(/\/workbench$/);

      await page.goto('/config');
      await expect(page.getByRole('heading', { name: '规则与字典配置', level: 1 })).toBeVisible();

      // ================================================================
      // 场景 1：单位类型（UNIT_TYPE）
      // ================================================================
      const unitTab = page.getByRole('tab', { name: '单位类型' });
      await expect(unitTab).toHaveAttribute('aria-selected', 'true');

      const unitRows = page.getByTestId('dict-row');
      await expect(unitRows.first()).toBeVisible();
      const initialUnitCount = await unitRows.count();
      expect(initialUnitCount).toBeGreaterThan(0);

      // 已有持久化行严禁出现「移除」按钮
      await expect(page.getByTestId('dict-remove-new-row')).toHaveCount(0);

      // 先对第一条已有持久化行做未保存编辑（追加一个示例同义词）
      const firstUnitSynonymsInput = unitRows.first().getByLabel('同义词（顿号/逗号分隔）');
      const originalUnitSynonyms = await firstUnitSynonymsInput.inputValue();
      const editedUnitSynonyms = originalUnitSynonyms
        ? `${originalUnitSynonyms}、T18示例单位`
        : 'T18示例单位';
      await firstUnitSynonymsInput.fill(editedUnitSynonyms);

      // 连续新增 3 条未保存行，其中第 3 条保持空白（模拟误点）
      const addButton = page.getByRole('button', { name: '新增条目' });
      await addButton.click();
      await addButton.click();
      await addButton.click();

      await expect(unitRows).toHaveCount(initialUnitCount + 3);
      const removeButtons = page.getByTestId('dict-remove-new-row');
      await expect(removeButtons).toHaveCount(3);

      // 确认已有持久化行依然无移除按钮，仅新增行有移除按钮
      for (let i = 0; i < initialUnitCount; i += 1) {
        await expect(unitRows.nth(i).getByTestId('dict-remove-new-row')).toHaveCount(0);
      }

      const newRowA = unitRows.nth(initialUnitCount);
      const newRowB = unitRows.nth(initialUnitCount + 1);
      const newRowC = unitRows.nth(initialUnitCount + 2);

      await newRowA.getByLabel('编码（大写）').fill('DRAFT_ALPHA');
      await newRowA.getByLabel('中文名称').fill('草稿甲（示例）');
      await newRowB.getByLabel('编码（大写）').fill('DRAFT_BETA');
      await newRowB.getByLabel('中文名称').fill('草稿乙（示例）');
      await expect(newRowC.getByLabel('编码（大写）')).toHaveValue('');

      // 桌面端 1280×800：无横向溢出、勾选框与移除按钮均单行不折行
      await assertZeroHorizontalOverflow(page);
      await assertSingleLineControl(newRowA.getByTestId('dict-remove-new-row'));
      await assertSingleLineControl(newRowA.locator('label', { hasText: /启用|已停用/ }));

      // 移动端 390×844：无横向溢出、勾选框与移除按钮均单行不折行
      await page.setViewportSize({ width: 390, height: 844 });
      await assertZeroHorizontalOverflow(page);
      await assertSingleLineControl(newRowA.getByTestId('dict-remove-new-row'));
      await assertSingleLineControl(newRowA.locator('label', { hasText: /启用|已停用/ }));
      await page.setViewportSize({ width: 1280, height: 800 });

      // 删除中间的新增行（DRAFT_BETA），验证其余新增行值不串位且已有行未保存修改仍保留
      await newRowB.getByTestId('dict-remove-new-row').click();
      await expect(unitRows).toHaveCount(initialUnitCount + 2);
      await expect(removeButtons).toHaveCount(2);
      await expect(unitRows.nth(initialUnitCount).getByLabel('编码（大写）')).toHaveValue(
        'DRAFT_ALPHA',
      );
      await expect(unitRows.nth(initialUnitCount).getByLabel('中文名称')).toHaveValue(
        '草稿甲（示例）',
      );
      await expect(unitRows.nth(initialUnitCount + 1).getByLabel('编码（大写）')).toHaveValue('');
      await expect(firstUnitSynonymsInput).toHaveValue(editedUnitSynonyms);

      // 继续移除剩余 2 条新增行（含空白误点行），验证可直接「保存配置」而不被必填校验阻塞
      await unitRows.nth(initialUnitCount + 1).getByTestId('dict-remove-new-row').click();
      await unitRows.nth(initialUnitCount).getByTestId('dict-remove-new-row').click();
      await expect(unitRows).toHaveCount(initialUnitCount);
      await expect(removeButtons).toHaveCount(0);
      await expect(firstUnitSynonymsInput).toHaveValue(editedUnitSynonyms);

      await page.getByRole('button', { name: '保存配置' }).click();
      await expect(page.getByRole('status')).toContainText(
        '已保存「单位类型」字典配置并记录审计日志',
      );
      await expect(firstUnitSynonymsInput).toHaveValue(editedUnitSynonyms);

      // 还原单位类型测试改动，保持测试库整洁
      await firstUnitSynonymsInput.fill(originalUnitSynonyms);
      await page.getByRole('button', { name: '保存配置' }).click();
      await expect(page.getByRole('status')).toContainText(
        '已保存「单位类型」字典配置并记录审计日志',
      );

      // ================================================================
      // 场景 2：行业与同义词（INDUSTRY）
      // ================================================================
      await page.getByRole('tab', { name: '行业与同义词' }).click();
      const industryRows = page.getByTestId('dict-row');
      await expect(industryRows.first()).toBeVisible();
      const initialIndustryCount = await industryRows.count();
      expect(initialIndustryCount).toBeGreaterThan(0);

      // 已有持久化行业行严禁出现「移除」按钮
      await expect(page.getByTestId('dict-remove-new-row')).toHaveCount(0);

      // 修改第一条已有行业行同义词，再误点「新增条目」
      const firstIndSynonymsInput = industryRows.first().getByLabel('同义词（顿号/逗号分隔）');
      const originalIndSynonyms = await firstIndSynonymsInput.inputValue();
      const editedIndSynonyms = originalIndSynonyms
        ? `${originalIndSynonyms}、T18示例行业`
        : 'T18示例行业';
      await firstIndSynonymsInput.fill(editedIndSynonyms);

      await page.getByRole('button', { name: '新增条目' }).click();
      await expect(industryRows).toHaveCount(initialIndustryCount + 1);
      await expect(page.getByTestId('dict-remove-new-row')).toHaveCount(1);

      const addedIndustryRow = industryRows.nth(initialIndustryCount);
      await assertZeroHorizontalOverflow(page);
      await assertSingleLineControl(addedIndustryRow.getByTestId('dict-remove-new-row'));

      await page.setViewportSize({ width: 390, height: 844 });
      await assertZeroHorizontalOverflow(page);
      await assertSingleLineControl(addedIndustryRow.getByTestId('dict-remove-new-row'));
      await page.setViewportSize({ width: 1280, height: 800 });

      // 点击移除该空白新增行，保留已有行未保存修改并顺利「保存配置」
      await addedIndustryRow.getByTestId('dict-remove-new-row').click();
      await expect(industryRows).toHaveCount(initialIndustryCount);
      await expect(page.getByTestId('dict-remove-new-row')).toHaveCount(0);
      await expect(firstIndSynonymsInput).toHaveValue(editedIndSynonyms);

      await page.getByRole('button', { name: '保存配置' }).click();
      await expect(page.getByRole('status')).toContainText(
        '已保存「行业与同义词」字典配置并记录审计日志',
      );
      await expect(firstIndSynonymsInput).toHaveValue(editedIndSynonyms);

      // 还原行业同义词测试改动
      await firstIndSynonymsInput.fill(originalIndSynonyms);
      await page.getByRole('button', { name: '保存配置' }).click();
      await expect(page.getByRole('status')).toContainText(
        '已保存「行业与同义词」字典配置并记录审计日志',
      );
    } finally {
      await context.close();
    }
  });
});
