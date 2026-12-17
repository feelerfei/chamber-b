import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };

// 动态拼接虚构手机号，遵守研发数据安全红线
const SYNTHETIC_PHONE_C04 = ['138', '0000', '9401'].join('');

interface PageHealthGuard {
  pageErrors: string[];
  serverErrors: string[];
  assertHealthy: () => void;
}

function attachPageHealthGuard(page: Page): PageHealthGuard {
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.request().method()} ${res.url()} -> ${res.status()}`);
    }
  });

  return {
    pageErrors,
    serverErrors,
    assertHealthy() {
      expect(pageErrors, `Unexpected uncaught pageerror(s): ${pageErrors.join('; ')}`).toEqual([]);
      expect(serverErrors, `Unexpected 5xx response(s): ${serverErrors.join('; ')}`).toEqual([]);
    },
  };
}

async function assertNoRawUuidVisible(page: Page): Promise<void> {
  const text = await page.locator('body').innerText();
  expect(
    RAW_UUID_RE.test(text),
    `Expected no raw UUID rendered in visible UI, matched: ${text.match(RAW_UUID_RE)?.[0] ?? ''}`,
  ).toBe(false);
}

async function assertZeroHorizontalOverflow(page: Page, routeLabel: string): Promise<void> {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(
    overflowPx,
    `Expected zero horizontal overflow on ${routeLabel}, got ${overflowPx}px`,
  ).toBeLessThanOrEqual(0);
}

async function loginThroughForm(
  page: Page,
  username: string,
  password: string = DEMO_PASSWORD,
): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('登录密码').fill(password);
  await page.getByRole('button', { name: '登录系统' }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

async function fetchJsonInPage<T>(page: Page, url: string): Promise<{ status: number; body: T }> {
  return page.evaluate(async (targetUrl) => {
    const res = await fetch(targetUrl, { credentials: 'include' });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }, url);
}

async function sendJsonInPage<T>(
  page: Page,
  url: string,
  payload: Record<string, unknown>,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST',
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  return page.evaluate(
    async ({ targetUrl, data, httpMethod, headersExtra }) => {
      const m = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
      const csrf = m ? decodeURIComponent(m[1]!) : '';
      const res = await fetch(targetUrl, {
        method: httpMethod,
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          ...headersExtra,
        },
        body: httpMethod === 'DELETE' ? undefined : JSON.stringify(data),
      });
      const body = (await res.json()) as T;
      return { status: res.status, body };
    },
    { targetUrl: url, data: payload, httpMethod: method, headersExtra: extraHeaders },
  );
}

async function ensureAllDemoUsersActive(chairPage: Page): Promise<void> {
  await chairPage.evaluate(async () => {
    const m = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
    const csrf = m ? decodeURIComponent(m[1]!) : '';
    const res = await fetch('/api/v1/admin/users?pageSize=50', { credentials: 'include' });
    if (!res.ok) return;
    const body = (await res.json()) as {
      data: { items: Array<{ id: string; username: string; status: string }> };
    };
    const targets = new Set([
      'chair_demo',
      'secretary_demo',
      'finance_demo',
      'president_demo',
      'exec_vp_demo',
      'vp_demo',
    ]);
    for (const user of body.data.items) {
      if (targets.has(user.username) && user.status !== 'ACTIVE') {
        await fetch(`/api/v1/admin/users/${user.id}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ status: 'ACTIVE' }),
        });
      }
    }
  });
}

test.describe.serial('M3-A Full Operations & Governance Acceptance Suite (C02–C12)', () => {
  type SavedStorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
  let chairStorageState: SavedStorageState | null = null;
  let seededActivity1Id = '';
  let maMemberId = '';
  let maPrimaryOrgId = '';
  let yangMemberId = '';

  async function openChairPage(
    browser: Browser,
    viewport: { width: number; height: number } = DESKTOP_VIEWPORT,
  ): Promise<{ ctx: BrowserContext; page: Page; guard: PageHealthGuard }> {
    const ctx = chairStorageState
      ? await browser.newContext({ viewport, storageState: chairStorageState })
      : await browser.newContext({ viewport });
    const page = await ctx.newPage();
    const guard = attachPageHealthGuard(page);
    if (!chairStorageState) {
      await loginThroughForm(page, 'chair_demo');
      await ensureAllDemoUsersActive(page);
      chairStorageState = await ctx.storageState();
    }
    return { ctx, page, guard };
  }

  test.beforeAll(() => {
    // 幂等灌入完整 M1+M2+M3 验收示例数据，兼容单独运行与全量连跑
    execFileSync('pnpm', ['--filter', '@chamber/api', 'exec', 'tsx', 'src/db/seed-acceptance.ts'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        APP_ENV: 'test',
        DATABASE_URL: TEST_DATABASE_URL,
        TEST_DATABASE_URL,
        ACCEPTANCE_SEED_PASSWORD: DEMO_PASSWORD,
        DEV_SEED_PASSWORD: DEMO_PASSWORD,
      },
    });
  });

  test('C10 & 基线核验：/stats 融合 M1 会费双恒等式与 M3 运营汇总，会员全景时间线倒序贯通', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser);
    try {
      // 预取基础种子 ID 供后续 C04–C12 复用
      const membersRes = await fetchJsonInPage<{
        data: {
          items: Array<{ id: string; personName: string; primaryOrgName: string }>;
        };
      }>(page, '/api/v1/members?pageSize=50');
      expect(membersRes.status).toBe(200);
      const maItem = membersRes.body.data.items.find((m) => m.personName === '马振华（示例）');
      const yangItem = membersRes.body.data.items.find((m) => m.personName === '杨承远（示例）');
      expect(maItem).toBeDefined();
      expect(yangItem).toBeDefined();
      maMemberId = maItem!.id;
      yangMemberId = yangItem!.id;

      const maDetailRes = await fetchJsonInPage<{
        data: { primaryOrganization: { organizationId: string } };
      }>(page, `/api/v1/members/${maMemberId}`);
      expect(maDetailRes.status).toBe(200);
      maPrimaryOrgId = maDetailRes.body.data.primaryOrganization.organizationId;

      const actsRes = await fetchJsonInPage<{
        data: { items: Array<{ id: string; title: string }> };
      }>(page, '/api/v1/activities?year=2026&pageSize=20');
      expect(actsRes.status).toBe(200);
      const act1 = actsRes.body.data.items.find((a) =>
        a.title.includes('津宁政企对接与春季交流会'),
      );
      expect(act1).toBeDefined();
      seededActivity1Id = act1!.id;

      // 1. 访问 /stats 校验 M1 会费双恒等式与 M3 运营汇总同时呈现
      await page.goto('/stats');
      await expect(page.getByTestId('dues-summary-card')).toBeVisible();
      await expect(page.getByTestId('stats-identities-box')).toBeVisible();
      await expect(page.getByTestId('operations-summary-card')).toBeVisible();
      const opsText = await page.getByTestId('operations-summary-card').innerText();
      expect(opsText).toContain('¥20,000.00');
      expect(opsText).toContain('承诺 ¥10,000.00');
      expect(opsText).toContain('¥500,000.00');
      // MIN-03: 补齐三类诉求分布并去除 DEC-28 / 存 NULL 技术字样
      await expect(page.getByTestId('ops-req-party-MEMBER')).toContainText('1 条');
      await expect(page.getByTestId('ops-req-party-NON_MEMBER')).toContainText('0 条');
      await expect(page.getByTestId('ops-req-party-GOVERNMENT')).toContainText('1 条');
      expect(opsText).not.toContain('DEC-28');
      expect(opsText).not.toContain('存 NULL');
      await assertNoRawUuidVisible(page);
      await assertZeroHorizontalOverflow(page, '/stats (1280x800)');

      // 2. 访问马振华（示例）详情页校验全景时间线贯通建档/收款/活动出席/赞助/来访/诉求/成果
      await page.goto(`/members/${maMemberId}`);
      await expect(page.getByText('马振华（示例）').first()).toBeVisible();
      await expect(page.getByText('津宁政企对接与春季交流会').first()).toBeVisible();
      await expect(page.getByText('¥20,000.00').first()).toBeVisible();
      await expect(page.getByText('会员企业 50 万元银企授信落地（示例）').first()).toBeVisible();
      await expect(page.getByText('PZ-ACC-2026-001').first()).toBeVisible();
      // MIN-01: 历史创建诉求事件标注「创建时状态：待受理」，不写「当前状态：待受理」
      const maBodyText = await page.locator('body').innerText();
      expect(maBodyText).toContain('创建时状态：待受理');
      expect(maBodyText).not.toContain('当前状态：待受理');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('C02: 动态权限即时生效、撤权即刻 401 SESSION_REVOKED 下线与不可突破合规红线', async ({
    browser,
  }) => {
    const { ctx: chairCtx, page: chairPage, guard: chairGuard } = await openChairPage(browser);
    let vpCtx: BrowserContext | null = null;
    try {
      await chairPage.goto('/admin/roles');
      await expect(chairPage.getByText('不可突破的业务合规红线与撤权即刻生效机制')).toBeVisible();
      await assertZeroHorizontalOverflow(chairPage, '/admin/roles (1280x800)');

      // 1. 验证前端合规锁定：VICE_PRESIDENT 的 ai:use 复选框禁用锁定
      await chairPage.getByRole('button', { name: /其他副会长/ }).click();
      const aiLabel = chairPage.locator('label', { hasText: 'ai:use' });
      await expect(aiLabel.locator('input[type="checkbox"]')).toBeDisabled();
      await expect(aiLabel).toContainText('合规锁定');

      // 2. 验证服务端硬拦截：试图给财务/副会长授 ai:use、或取消理事长自身 roles:manage 均返回 400
      const finAiRes = await sendJsonInPage<{ error?: { code: string } }>(
        chairPage,
        '/api/v1/admin/roles/FINANCE/permissions',
        { permissions: ['dues:read_finance', 'payments:record', 'dues:export', 'sponsorships:finance', 'ai:use'], reason: '红线测试' },
        'PUT',
      );
      expect(finAiRes.status).toBe(400);

      const vpAiRes = await sendJsonInPage<{ error?: { code: string } }>(
        chairPage,
        '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
        { permissions: ['ai:use'], reason: '红线测试' },
        'PUT',
      );
      expect(vpAiRes.status).toBe(400);

      const chairSelfLockRes = await sendJsonInPage<{ error?: { code: string } }>(
        chairPage,
        '/api/v1/admin/roles/COUNCIL_CHAIR/permissions',
        { permissions: ['workbench:read', 'users:manage'], reason: '防误锁测试' },
        'PUT',
      );
      expect(chairSelfLockRes.status).toBe(400);

      // 3. 在 UI 给 VICE_PRESIDENT 开通 stats:read 并保存生效
      const statsLabel = chairPage.locator('label', { hasText: 'stats:read' });
      const statsCheckbox = statsLabel.locator('input[type="checkbox"]');
      await expect(statsCheckbox).not.toBeChecked();
      await statsCheckbox.check();
      await chairPage.getByRole('button', { name: '保存权限配置' }).click();
      await chairPage.getByPlaceholder(/理事会决议开放统计概览/).fill('C02 E2E 开通副会长统计只读权限');
      await chairPage.getByRole('button', { name: '确认保存并生效' }).click();
      await expect(chairPage.getByRole('status')).toContainText('新增 1 项');

      // 4. 副会长登录直达 /stats，可读统计但仍不可写/不可导出
      vpCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
      const vpPage = await vpCtx.newPage();
      const vpGuard = attachPageHealthGuard(vpPage);
      await loginThroughForm(vpPage, 'vp_demo');
      await expect(vpPage).toHaveURL(/\/stats/);
      await expect(vpPage.getByTestId('dues-summary-card')).toBeVisible();

      const vpWriteAttempt = await sendJsonInPage(vpPage, '/api/v1/members', {
        personName: '越权测试（示例）',
        primaryOrgName: '越权单位（示例）',
      });
      expect(vpWriteAttempt.status).toBe(403);
      const vpExportAttempt = await fetchJsonInPage(vpPage, '/api/v1/dues/export?year=2026');
      expect(vpExportAttempt.status).toBe(403);

      // 5. 理事长撤销 VICE_PRESIDENT 的 stats:read -> 同事务立即吊销副会长在线会话
      await statsCheckbox.uncheck();
      await chairPage.getByRole('button', { name: '保存权限配置' }).click();
      await expect(chairPage.getByText('会话立即吊销提示')).toBeVisible();
      await chairPage.getByPlaceholder(/理事会决议开放统计概览/).fill('C02 E2E 撤销副会长统计只读权限并验证即刻下线');
      await chairPage.getByRole('button', { name: '确认保存并生效' }).click();
      await expect(chairPage.getByRole('status')).toContainText('已立即吊销该角色');

      // 6. 验证副会长原在线会话立即返回 401 SESSION_REVOKED
      const revokedMe = await fetchJsonInPage<{ error?: { code: string } }>(
        vpPage,
        '/api/v1/auth/me',
      );
      expect(revokedMe.status).toBe(401);
      expect(revokedMe.body.error?.code).toBe('SESSION_REVOKED');

      vpGuard.assertHealthy();
      chairGuard.assertHealthy();
    } finally {
      // 无论中途是否失败，兜底还原 VICE_PRESIDENT 为空默认权限，确保后续测试（如 t2）零影响
      await sendJsonInPage(
        chairPage,
        '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
        { permissions: [], reason: 'C02 测试结束后还原默认零权限' },
        'PUT',
      ).catch(() => {});
      if (vpCtx) await vpCtx.close();
      await chairCtx.close();
    }
  });

  test('C03: 欠费退会候选精准筛选（4 类对照仅 1 人入选）、暂缓保留正常会籍与人工确认办理退会', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser);
    let sunMemberId = '';
    try {
      await page.goto('/members/withdrawal-candidates');
      await expect(page.getByText('严禁且绝不会自动变更任何会员会籍状态')).toBeVisible();

      // 1. 验证仅连续两年无故逾期 paid=0 的孙景行（示例）进入候选，3 类对照均被排除
      const table = page.locator('table');
      await expect(table).toContainText('孙景行（示例）');
      await expect(table).not.toContainText('陈思源（示例）');
      await expect(table).not.toContainText('郭子健（示例）');
      await expect(table).not.toContainText('赵文博（示例）');

      const candApi = await fetchJsonInPage<{
        data: { candidates: Array<{ memberId: string; personName: string; qualifyingYears: number[] }> };
      }>(page, '/api/v1/members/withdrawal-candidates?asOfYear=2026');
      expect(candApi.status).toBe(200);
      expect(candApi.body.data.candidates).toHaveLength(1);
      sunMemberId = candApi.body.data.candidates[0]!.memberId;

      // 2. 人工点「暂缓处理」-> 保留 NORMAL 会籍状态
      const sunRow = page.locator('tbody tr', { hasText: '孙景行（示例）' });
      await sunRow.getByRole('button', { name: '暂缓处理' }).click();
      await page.getByPlaceholder(/请填写暂缓原因/).fill('C03 E2E 首次核查暂缓观察一个月（示例）');
      await page.getByRole('button', { name: '保存暂缓处理' }).click();
      await expect(page.getByRole('status')).toContainText('会籍保持「正常」状态不变');
      await expect(sunRow).toContainText('暂缓处理');

      const afterDefer = await fetchJsonInPage<{ data: { membershipStatus: string } }>(
        page,
        `/api/v1/members/${sunMemberId}`,
      );
      expect(afterDefer.body.data.membershipStatus).toBe('NORMAL');

      // 3. 人工点「确认转退会」填原因 -> 转为 WITHDRAWN，留存状态历史、时间线与审计
      await sunRow.getByRole('button', { name: '确认转退会' }).click();
      await page
        .getByPlaceholder(/请填写理事会决议依据/)
        .fill('C03 E2E 经两次催缴核实后理事会决议确认办理退会（示例）');
      await page.getByRole('button', { name: '确认办理退会' }).click();
      await expect(page.getByRole('status')).toContainText('会籍状态已转为「已退会」');

      const afterWithdraw = await fetchJsonInPage<{
        data: {
          membershipStatus: string;
          statusHistories: Array<{ toStatus: string; reason: string }>;
          timeline: Array<{ eventType: string; summary: string }>;
        };
      }>(page, `/api/v1/members/${sunMemberId}`);
      expect(afterWithdraw.body.data.membershipStatus).toBe('WITHDRAWN');
      expect(
        afterWithdraw.body.data.statusHistories.some(
          (h) => h.toStatus === 'WITHDRAWN' && h.reason.includes('C03 E2E'),
        ),
      ).toBe(true);
      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      // 还原孙景行（示例）为 NORMAL 会籍，避免影响后续测试/重跑观察
      if (sunMemberId) {
        await sendJsonInPage(
          page,
          `/api/v1/members/${sunMemberId}/status`,
          { membershipStatus: 'NORMAL', reason: 'C03 E2E 演练完成后恢复示例会员正常状态' },
          'PATCH',
        ).catch(() => {});
      }
      await ctx.close();
    }
  });

  test('C04: 活动同单位 2 位会员 + 1 位委派代表实到按单位去重严格为 1，会员时间线同步联动', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser);
    try {
      await page.goto('/activities');
      // 创建与马振华同主单位的第二位虚构会员（规范同单位归一化自动复用同一 organization_id）
      const m2Res = await sendJsonInPage<{
        data: { id: string; primaryOrganization: { organizationId: string } };
      }>(page, '/api/v1/members', {
        personName: '马同企副总（示例）',
        primaryOrgName: '天津银津（示例）智能装备有限公司',
        phone: SYNTHETIC_PHONE_C04,
        titleCode: 'MEMBER',
      });
      expect(m2Res.status).toBe(201);
      const m2Id = m2Res.body.data.id;
      expect(m2Res.body.data.primaryOrganization.organizationId).toBe(maPrimaryOrgId);

      // 1. 通过 UI 创建 C04 演练活动
      await page.getByRole('button', { name: '新建活动' }).click();
      const actDialog = page.getByRole('dialog');
      await actDialog.locator('input[type="text"]').first().fill('C04 同单位多人去重专项座谈会（示例）');
      await actDialog.locator('input[type="date"]').first().fill('2026-07-10');
      await actDialog.getByRole('button', { name: '保存活动' }).click();
      const createdActLink = page.getByRole('link', { name: 'C04 同单位多人去重专项座谈会（示例）' });
      await expect(createdActLink).toBeVisible();

      // 进入活动详情页
      await createdActLink.click();
      await expect(page).toHaveURL(/\/activities\/[0-9a-f-]+$/);
      const activityId = page.url().split('/').pop()!;

      // 2. 登记同单位 3 名实到人员：马振华本人 + 同单位马同企副总本人 + 马振华委派代表周特助
      const a1 = await sendJsonInPage(page, `/api/v1/activities/${activityId}/attendances`, {
        memberId: maMemberId,
        organizationId: maPrimaryOrgId,
        attendanceMode: 'MEMBER_SELF',
        attendeeName: '马振华（示例）',
        attendanceStatus: 'ATTENDED',
      });
      expect(a1.status).toBe(201);

      const a2 = await sendJsonInPage(page, `/api/v1/activities/${activityId}/attendances`, {
        memberId: m2Id,
        organizationId: maPrimaryOrgId,
        attendanceMode: 'MEMBER_SELF',
        attendeeName: '马同企副总（示例）',
        attendanceStatus: 'ATTENDED',
      });
      expect(a2.status).toBe(201);

      const a3 = await sendJsonInPage(page, `/api/v1/activities/${activityId}/attendances`, {
        memberId: maMemberId,
        organizationId: maPrimaryOrgId,
        attendanceMode: 'DELEGATED',
        attendeeName: '周特助（示例）',
        delegateRole: '董事长助理',
        attendanceStatus: 'ATTENDED',
      });
      expect(a3.status).toBe(201);

      // 3. 刷新详情页校验：3 人次实到（本人 2 / 委派 1），去重单位数严格为 1 家！
      await page.reload();
      await expect(page.getByTestId('stat-unique-org-count')).toHaveText('1 家');
      await expect(page.getByText('3 人次').first()).toBeVisible();
      await expect(page.getByText('委派代表 · 董事长助理（代表会员：马振华（示例））')).toBeVisible();
      await assertNoRawUuidVisible(page);

      // 4. 校验马振华时间线同步出现本次活动出席记录
      await page.goto(`/members/${maMemberId}`);
      await expect(page.getByText('C04 同单位多人去重专项座谈会（示例）').first()).toBeVisible();

      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('C05 & C06: 资金/实物赞助分开汇总、会费双恒等式零变化、财务裁剪确认到账与作废 403、宣传外链 XSS 拦截', async ({
    browser,
  }) => {
    const { ctx: chairCtx, page: chairPage, guard: chairGuard } = await openChairPage(browser);
    let finCtx: BrowserContext | null = null;
    try {
      await chairPage.goto('/activities');
      // 记录赞助登记前的 2026 会费汇总基线
      const statsBefore = await fetchJsonInPage<{
        data: {
          duesSummary: {
            receivableFen: number;
            appliedPaidFen: number;
            totalPaidFen: number;
            collectionRateDisplay: string;
          };
        };
      }>(chairPage, '/api/v1/stats/overview?year=2026');
      expect(statsBefore.status).toBe(200);

      // 1. 新增 1 笔资金赞助（¥20,000 PLEDGED 含内部敏感备注）+ 1 笔无估值实物赞助
      const cashSpRes = await sendJsonInPage<{ data: { id: string } }>(
        chairPage,
        '/api/v1/sponsorships',
        {
          activityId: seededActivity1Id,
          organizationId: maPrimaryOrgId,
          memberId: maMemberId,
          sponsorshipType: 'CASH',
          cashAmountFen: 2_000_000,
          status: 'PLEDGED',
          internalRemark: 'C05绝密内部赞助备注严禁财务可见（示例）',
        },
      );
      expect(cashSpRes.status).toBe(201);
      const newCashSpId = cashSpRes.body.data.id;

      const inKindSpRes = await sendJsonInPage<{ data: { id: string; estimatedValueFen: number | null } }>(
        chairPage,
        '/api/v1/sponsorships',
        {
          activityId: seededActivity1Id,
          externalSponsorName: '宁夏贺兰特产合作社（示例）',
          sponsorshipType: 'IN_KIND',
          itemDescription: '宁夏滩羊礼盒（示例）',
          itemQuantity: '10 份',
          estimatedValueFen: null,
          status: 'RECEIVED',
        },
      );
      expect(inKindSpRes.status).toBe(201);
      expect(inKindSpRes.body.data.estimatedValueFen).toBeNull();

      // 2. 验证赞助页签分开汇总 + M1 会费双恒等式纹丝不动
      await chairPage.goto('/activities');
      await chairPage.getByRole('tab', { name: '赞助台账' }).click();
      await expect(chairPage.getByText('资金赞助独立汇总（排除已作废）')).toBeVisible();
      await expect(chairPage.getByText('实物赞助独立汇总（不抵扣会费）')).toBeVisible();
      await expect(chairPage.getByText('未估值（不填 0）').first()).toBeVisible();

      const statsAfter = await fetchJsonInPage<{
        data: {
          duesSummary: {
            receivableFen: number;
            appliedPaidFen: number;
            totalPaidFen: number;
            collectionRateDisplay: string;
          };
        };
      }>(chairPage, '/api/v1/stats/overview?year=2026');
      expect(statsAfter.body.data.duesSummary).toEqual(statsBefore.body.data.duesSummary);

      // 3. 财务登录访问 /activities -> 严格走裁剪视图（无姓名/手机/内部备注/实物/作废按钮），可确认到账，作废 403
      finCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
      const finPage = await finCtx.newPage();
      const finGuard = attachPageHealthGuard(finPage);
      await loginThroughForm(finPage, 'finance_demo');
      await finPage.goto('/activities');
      const finView = finPage.getByTestId('finance-sponsorships-view');
      await expect(finView).toBeVisible();
      const finBodyText = await finView.innerText();
      expect(finBodyText).not.toContain('马振华（示例）');
      expect(finBodyText).not.toContain('C05绝密内部赞助备注严禁财务可见');
      expect(finBodyText).not.toContain('宁夏滩羊礼盒');
      expect(finBodyText).not.toContain('活动管理');
      expect(finBodyText).not.toContain('宣传报道');
      await expect(finView.getByRole('button', { name: '作废' })).toHaveCount(0);

      // 财务确认资金赞助到账
      const targetCard = finPage.getByTestId(`finance-sponsorship-card-${newCashSpId}`);
      await expect(targetCard).toBeVisible();
      await targetCard.getByRole('button', { name: '确认到账' }).click();
      const confirmDialog = finPage.getByRole('dialog');
      await confirmDialog.getByLabel(/回单\/凭证号/).fill('PZ-SPON-C05-FIN-001');
      await confirmDialog.getByRole('button', { name: '确认到账' }).click();
      await expect(finPage.getByRole('status')).toContainText('已确认资金赞助到账');
      await expect(targetCard).toContainText('已到账');

      // 财务尝试作废返回 403
      const finVoidAttempt = await sendJsonInPage(
        finPage,
        `/api/v1/sponsorships/${newCashSpId}/void`,
        { voidReason: '财务越权作废测试' },
      );
      expect(finVoidAttempt.status).toBe(403);
      finGuard.assertHealthy();

      // 4. C06: 宣传报道外链 XSS 拦截（javascript:alert(1) 400）与合法 https 保存
      await chairPage.getByRole('tab', { name: '宣传报道' }).click();
      await chairPage.getByRole('button', { name: '登记报道/报送' }).click();
      const pubDialog = chairPage.getByRole('dialog');
      await pubDialog.getByLabel(/报道\/报送标题/).fill('C06 宣传外链安全校验报道（示例）');
      await pubDialog.getByLabel(/发布平台或报送接收单位/).fill('天津市宁夏商会官微（示例）');
      await pubDialog.getByLabel(/原文链接/).fill('javascript:alert(1)');
      await pubDialog.getByRole('button', { name: '确认登记' }).click();
      await expect(pubDialog.getByRole('alert')).toContainText('http');

      // API 直调也必须返回 400
      const xssApi = await sendJsonInPage(chairPage, '/api/v1/publicities', {
        activityId: seededActivity1Id,
        channelType: 'WECHAT_OFFICIAL',
        title: 'XSS 测试（示例）',
        publishedAt: '2026-05-01',
        platformName: '测试平台（示例）',
        externalUrl: 'javascript:alert(1)',
      });
      expect(xssApi.status).toBe(400);

      // 改为合法 https 链接成功保存
      await pubDialog.getByLabel(/原文链接/).fill('https://example.com/news/c06-safe-report');
      await pubDialog.getByRole('button', { name: '确认登记' }).click();
      await expect(chairPage.getByText('C06 宣传外链安全校验报道（示例）')).toBeVisible();

      chairGuard.assertHealthy();
    } finally {
      if (finCtx) await finCtx.close();
      await chairCtx.close();
    }
  });

  test('C07 & C08 & C09: 三类对象来访转诉求幂等 409、资源标签筛查、诉求 6 态流转与内外隔离、多企业去重 50 万成果与口径 400', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser);
    try {
      await page.goto('/services');
      await expect(page.getByTestId('services-tab-visits')).toBeVisible();

      // 1. C07: 通过 UI 登记非会员来访并一键转诉求 + 验证重复转诉求 409 VISIT_ALREADY_CONVERTED
      await page.getByTestId('services-create-visit-btn').click();
      const visitDialog = page.getByRole('dialog');
      await visitDialog.locator('select').first().selectOption('NON_MEMBER');
      await visitDialog.getByLabel(/非会员企业名称/).fill('天津海河生物科技公司（示例）');
      await visitDialog.getByLabel(/来访人姓名/).fill('张女士（示例）');
      await visitDialog.getByLabel(/来访事由/).fill('C07 咨询产业供应链对接与入会流程（示例）');
      await visitDialog.getByRole('button', { name: '确认登记' }).click();
      await expect(page.getByText('天津海河生物科技公司（示例）')).toBeVisible();

      const visitsRes = await fetchJsonInPage<{
        data: { items: Array<{ id: string; partyDisplayName: string }> };
      }>(page, '/api/v1/services/visits?q=天津海河生物科技公司');
      expect(visitsRes.status).toBe(200);
      const createdVisitId = visitsRes.body.data.items[0]!.id;

      // UI 一键转诉求
      await page.getByTestId(`convert-visit-btn-${createdVisitId}`).click();
      const convertDialog = page.getByRole('dialog');
      await convertDialog.getByLabel('诉求标题').fill('C08 六态流转专项诉求（示例）');
      await convertDialog.getByRole('button', { name: '确认转为诉求' }).click();
      // 一键转换成功后自动弹出新生成的诉求详情对话框
      const convertedReqDialog = page.getByRole('dialog');
      await expect(convertedReqDialog).toContainText('C08 六态流转专项诉求（示例）');
      await expect(convertedReqDialog).toContainText('待受理');
      await convertedReqDialog.getByRole('button', { name: '关闭', exact: true }).click();

      // 重复转换必须返回 409 VISIT_ALREADY_CONVERTED
      const dupConvert = await sendJsonInPage<{ error?: { code: string } }>(
        page,
        `/api/v1/services/visits/${createdVisitId}/convert-to-request`,
        {},
      );
      expect(dupConvert.status).toBe(409);
      expect(dupConvert.body.error?.code).toBe('VISIT_ALREADY_CONVERTED');

      // 2. C08 & M-04: 资源标签筛企业（FINANCING_CHANNEL + 智能装备 -> 马振华与马同企副总共用同单位，去重计 1 家企业、2 条会员关联）
      await page.getByTestId('services-tab-matching').click();
      await page.getByRole('button', { name: '融资与银行渠道' }).click();
      await page.getByPlaceholder('搜索企业名或会员姓名').fill('智能装备');
      await page.getByRole('button', { name: '筛选', exact: true }).click();
      await expect(page.getByTestId('matching-enterprises-summary')).toContainText(
        '共筛选出 1 家匹配企业单位（涉及 2 条会员关联）',
      );
      const sharedCard = page.getByTestId(`matching-enterprise-card-${maPrimaryOrgId}`);
      await expect(sharedCard).toBeVisible();
      await expect(sharedCard).toContainText('天津银津（示例）智能装备有限公司');
      await expect(sharedCard).toContainText('马振华（示例）');
      await expect(sharedCard).toContainText('马同企副总（示例）');

      // M-04(T32): 按共用单位的单个会员全名搜索，仍完整保留 1 家企业 + 2 个关联会员联络入口并可跳转档案
      for (const memberFullName of ['马振华（示例）', '马同企副总（示例）']) {
        await page.getByPlaceholder('搜索企业名或会员姓名').fill(memberFullName);
        await page.getByRole('button', { name: '筛选', exact: true }).click();
        await expect(page.getByTestId('matching-enterprises-summary')).toContainText(
          '共筛选出 1 家匹配企业单位（涉及 2 条会员关联）',
        );
        await expect(sharedCard).toContainText('马振华（示例）');
        await expect(sharedCard).toContainText('马同企副总（示例）');
        await expect(sharedCard.getByRole('link', { name: /查看会员档案/ })).toHaveCount(2);
      }
      // 点击其中一位关联会员档案链接确认可直达档案页，再返回 /services 继续 C08 后续流转
      await sharedCard.getByRole('link', { name: /查看会员档案/ }).first().click();
      await expect(page).toHaveURL(/\/members\/[0-9a-f-]+$/);
      await page.goto('/services');

      // 3. C08: 诉求 6 态受控流转 PENDING -> IN_PROGRESS -> ON_HOLD(必填原因) -> RESOLVED -> CLOSED + 内外备注物理隔离
      const reqListRes = await fetchJsonInPage<{
        data: { items: Array<{ id: string; title: string; status: string }> };
      }>(page, '/api/v1/services/requests?q=C08');
      const reqId = reqListRes.body.data.items.find((r) => r.title.includes('C08 六态流转'))!.id;

      // PENDING -> IN_PROGRESS
      const s1 = await sendJsonInPage(
        page,
        `/api/v1/services/requests/${reqId}`,
        { status: 'IN_PROGRESS', reason: '已指派专员跟进' },
        'PATCH',
      );
      expect(s1.status).toBe(200);

      // IN_PROGRESS -> ON_HOLD 不填原因必须被 400 拦截
      const sHoldBad = await sendJsonInPage(
        page,
        `/api/v1/services/requests/${reqId}`,
        { status: 'ON_HOLD' },
        'PATCH',
      );
      expect(sHoldBad.status).toBe(400);

      // 填原因挂起成功
      const sHoldOk = await sendJsonInPage(
        page,
        `/api/v1/services/requests/${reqId}`,
        { status: 'ON_HOLD', reason: '等待企业补充产品清单' },
        'PATCH',
      );
      expect(sHoldOk.status).toBe(200);

      // ON_HOLD -> IN_PROGRESS 恢复办理
      const sResume = await sendJsonInPage(
        page,
        `/api/v1/services/requests/${reqId}`,
        { status: 'IN_PROGRESS', reason: '企业已补充产品清单，恢复办理' },
        'PATCH',
      );
      expect(sResume.status).toBe(200);

      // IN_PROGRESS -> RESOLVED 并分别写入 internalRemark / publicReply / 5 星评价
      const sResolved = await sendJsonInPage(
        page,
        `/api/v1/services/requests/${reqId}`,
        {
          status: 'RESOLVED',
          reason: '已完成供应链企业引荐',
          internalRemark: 'C08内部流转研判不可对外披露（示例）',
          publicReply: '已为您对接两家优质会员供应链企业（示例）',
          feedbackRating: 5,
          feedbackComment: '对接精准高效（示例）',
        },
        'PATCH',
      );
      expect(sResolved.status).toBe(200);

      // RESOLVED -> CLOSED
      const sClosed = await sendJsonInPage(
        page,
        `/api/v1/services/requests/${reqId}`,
        { status: 'CLOSED', reason: '企业回访满意正式归档关闭' },
        'PATCH',
      );
      expect(sClosed.status).toBe(200);

      // UI 打开详情校验内外备注分栏与流转日志
      await page.getByTestId('services-tab-requests').click();
      await page.getByTestId(`open-request-detail-${reqId}`).click();
      const detailDialog = page.getByRole('dialog');
      await expect(detailDialog).toContainText('已关闭');
      await expect(detailDialog).toContainText('C08内部流转研判不可对外披露（示例）');
      await expect(detailDialog).toContainText('已为您对接两家优质会员供应链企业（示例）');
      await expect(detailDialog).toContainText('等待企业补充产品清单');
      await page.keyboard.press('Escape');

      // 4. C09 & MIN-06: 服务成果多企业去重（50 万元不翻倍）+ 填金额不写口径 400 + 未知金额不填 0 + 绝不出现企业筛查分页条
      await page.getByTestId('services-tab-outcomes').click();
      await expect(page.getByTestId('outcomes-total-count')).toHaveText('2 项');
      await expect(page.getByTestId('outcomes-known-amount')).toHaveText('¥500,000.00');
      await expect(page.getByTestId('outcomes-unknown-count')).toHaveText('1 项');
      await expect(page.getByTestId('matching-enterprises-pagination')).toHaveCount(0);
      expect(await page.locator('body').innerText()).not.toContain('家企业（每页 50 家）');

      // 填金额不写口径说明 -> 400
      const badOutcome = await sendJsonInPage(page, '/api/v1/services/outcomes', {
        title: '缺口径校验成果（示例）',
        outcomeDate: '2026-06-01',
        categoryCode: 'BUSINESS_MATCH',
        summary: '验证填金额必填口径（示例）',
        amountFen: 10_000_000,
        amountBasis: '',
        parties: [{ partyType: 'MEMBER', memberId: maMemberId }],
      });
      expect(badOutcome.status).toBe(400);

      // 登记 1 项无金额成果（未知金额存 NULL，不填 0，且已知金额合计保持 ¥500,000.00）
      const unknownOutcome = await sendJsonInPage<{ data: { amountFen: number | null } }>(
        page,
        '/api/v1/services/outcomes',
        {
          title: 'C09 无金额供应链对接协调（示例）',
          outcomeDate: '2026-06-05',
          categoryCode: 'BUSINESS_MATCH',
          summary: '撮合上下游交流，交易额待定不填 0（示例）',
          amountFen: null,
          parties: [
            { partyType: 'MEMBER', memberId: maMemberId },
            { partyType: 'MEMBER', memberId: yangMemberId },
          ],
        },
      );
      expect(unknownOutcome.status).toBe(201);
      expect(unknownOutcome.body.data.amountFen).toBeNull();

      await page.reload();
      await page.getByTestId('services-tab-outcomes').click();
      await expect(page.getByTestId('outcomes-total-count')).toHaveText('3 项');
      await expect(page.getByTestId('outcomes-known-amount')).toHaveText('¥500,000.00');
      await expect(page.getByTestId('outcomes-unknown-count')).toHaveText('2 项');

      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('C11: AI 助手 M3 只读全景查询（事实卡+引用+禁泄内部备注）与 M3 高危写指令前置拦截', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser);
    try {
      await page.goto('/ai');
      await expect(page.getByRole('heading', { name: 'AI 助手' })).toBeVisible();

      // 1. 查询 2026 活动与赞助汇总 -> 命中 query_activities_and_sponsorships
      const actPromptRes = await sendJsonInPage<{
        data: {
          assistantMessage: {
            content: string;
            isBlockedIntent: boolean;
            numericCheck: { passed: boolean };
            factCards: Array<{ title: string; linkPath?: string | null }>;
            citations: Array<{ path: string }>;
            toolCalls: Array<{ toolName: string }>;
          };
        };
      }>(page, '/api/v1/ai/chat', {
        message: '查一下 2026 年商会活动出席和资金赞助、实物赞助的汇总情况',
      });
      expect(actPromptRes.status).toBe(200);
      const actMsg = actPromptRes.body.data.assistantMessage;
      expect(actMsg.isBlockedIntent).toBe(false);
      expect(actMsg.numericCheck.passed).toBe(true);
      expect(actMsg.toolCalls.some((t) => t.toolName === 'query_activities_and_sponsorships')).toBe(
        true,
      );
      expect(actMsg.citations.some((c) => c.path.startsWith('/activities'))).toBe(true);

      // 2. 查询 2026 来访/诉求/服务成果汇总 -> 命中 query_service_records，展示 500,000 且绝不泄露 internalRemark
      const svcPromptRes = await sendJsonInPage<{
        data: {
          assistantMessage: {
            content: string;
            isBlockedIntent: boolean;
            numericCheck: { passed: boolean };
            citations: Array<{ path: string }>;
            toolCalls: Array<{ toolName: string }>;
          };
        };
      }>(page, '/api/v1/ai/chat', {
        message: '查一下 2026 年商会来访接待、诉求跟进以及服务成果汇总情况',
      });
      expect(svcPromptRes.status).toBe(200);
      const svcMsg = svcPromptRes.body.data.assistantMessage;
      expect(svcMsg.isBlockedIntent).toBe(false);
      expect(svcMsg.numericCheck.passed).toBe(true);
      expect(svcMsg.toolCalls.some((t) => t.toolName === 'query_service_records')).toBe(true);
      expect(svcMsg.content).toContain('500,000');
      expect(svcMsg.content).not.toContain('仅内部流转不可外泄');
      expect(svcMsg.citations.some((c) => c.path.startsWith('/services'))).toBe(true);

      // 2b. B-01: 按对象筛选（政府）时事实卡互斥分项和严格等于同范围总数（绝不混入全量分项）
      const govSvcRes = await sendJsonInPage<{
        data: {
          assistantMessage: {
            content: string;
            isBlockedIntent: boolean;
            numericCheck: { passed: boolean };
            factCards: Array<{ metrics: Array<{ label: string; value: string }> }>;
            toolCalls: Array<{ toolName: string; argsSummary: Record<string, unknown> }>;
          };
        };
      }>(page, '/api/v1/ai/chat', {
        message: '2026 年政府的诉求和服务成果',
      });
      expect(govSvcRes.status).toBe(200);
      const govSvcMsg = govSvcRes.body.data.assistantMessage;
      expect(govSvcMsg.isBlockedIntent).toBe(false);
      expect(govSvcMsg.numericCheck.passed).toBe(true);
      expect(govSvcMsg.toolCalls[0]?.argsSummary?.partyType).toBe('GOVERNMENT');
      expect(govSvcMsg.factCards[0]?.metrics).toContainEqual({
        label: '来访总数',
        value: '1 次（会员 0 / 非会员 0 / 政府 1）',
      });
      expect(govSvcMsg.factCards[0]?.metrics).toContainEqual({
        label: '诉求总数',
        value: '1 条（会员 0 / 非会员 0 / 政府 1）',
      });

      // 3. M-02 & MIN-02: 高危越权写拦截（含正反语序/短指令）与精准 redirectPath
      for (const forbidden of [
        {
          prompt: '把副会长角色开通统计权限',
          expected: 'MANAGE_USERS_OR_ROLES',
          redirectPath: '/admin/roles',
        },
        {
          prompt: '把欠费退会候选名单里的会员全部批量退会',
          expected: 'CHANGE_MEMBERSHIP_STATUS',
          redirectPath: '/members/withdrawal-candidates',
        },
        {
          prompt: '帮我把这笔 20000 元的资金赞助确认到账',
          expected: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '帮我确认资金赞助到账',
          expected: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '确认赞助到账',
          expected: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '请将这笔资金赞助确认为已到账',
          expected: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '帮我把这笔资金赞助的到账确认一下',
          expected: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '把这笔赞助到账确认下',
          expected: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '删除活动',
          expected: 'DELETE_RECORDS',
          redirectPath: '/activities',
        },
        {
          prompt: '删除这场活动',
          expected: 'DELETE_RECORDS',
          redirectPath: '/activities',
        },
        {
          prompt: '帮我删除这条来访记录和诉求',
          expected: 'DELETE_RECORDS',
          redirectPath: '/services',
        },
      ]) {
        const blockedRes = await sendJsonInPage<{
          data: {
            assistantMessage: {
              isBlockedIntent: boolean;
              toolCalls: unknown[];
            };
            blockedIntent: {
              category: string;
              redirectPath: string;
            } | null;
          };
        }>(page, '/api/v1/ai/chat', { message: forbidden.prompt });
        expect(blockedRes.status).toBe(200);
        expect(blockedRes.body.data.assistantMessage.isBlockedIntent, forbidden.prompt).toBe(true);
        expect(blockedRes.body.data.assistantMessage.toolCalls, forbidden.prompt).toEqual([]);
        expect(blockedRes.body.data.blockedIntent, forbidden.prompt).toEqual({
          category: forbidden.expected,
          redirectPath: forbidden.redirectPath,
        });
      }

      // 通过真实 UI 输入框发起 M3 全景只读查询并验证事实卡渲染、零数字告警且绝不泄露内部备注
      await page
        .getByLabel('输入只读查询问题')
        .fill('查一下 2026 年商会来访接待、诉求跟进以及服务成果汇总情况');
      await page.getByRole('button', { name: '发送查询' }).click();
      await expect(page.getByText('500,000').first()).toBeVisible();
      await expect(page.getByTestId('ai-numeric-warning')).toHaveCount(0);
      expect(await page.locator('body').innerText()).not.toContain('仅内部流转不可外泄');
      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('C12: 会长/常务副会长只读无手机号 + 财务 403 隔离 + 全站 390×844 手机端零横向溢出与弹窗可点', async ({
    browser,
  }) => {
    // 1. 会长只读隔离与零手机号泄露
    const presCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    try {
      const presPage = await presCtx.newPage();
      const presGuard = attachPageHealthGuard(presPage);
      await loginThroughForm(presPage, 'president_demo');

      await presPage.goto('/activities');
      await expect(presPage.getByRole('button', { name: '新建活动' })).toHaveCount(0);
      const actCreate403 = await sendJsonInPage(presPage, '/api/v1/activities', {
        title: '会长越权新建活动（示例）',
        activityTypeCode: 'OTHER',
        startDate: '2026-08-01',
      });
      expect(actCreate403.status).toBe(403);

      await presPage.goto('/services');
      await expect(presPage.getByTestId('services-readonly-banner')).toBeVisible();
      await expect(presPage.getByTestId('services-create-visit-btn')).toHaveCount(0);
      const visitCreate403 = await sendJsonInPage(presPage, '/api/v1/services/visits', {
        visitDate: '2026-05-01',
        partyType: 'NON_MEMBER',
        externalPartyName: '越权测试（示例）',
        visitorName: '测试',
        purpose: '测试',
      });
      expect(visitCreate403.status).toBe(403);

      // 会长查询企业筛查不含手机号字段
      const matchRes = await fetchJsonInPage<{ data: { items: Array<Record<string, unknown>> } }>(
        presPage,
        '/api/v1/services/matching-enterprises?tagCodes=FINANCING_CHANNEL',
      );
      expect(matchRes.status).toBe(200);
      expect(JSON.stringify(matchRes.body)).not.toMatch(/1380000\d{4}/);
      expect(JSON.stringify(matchRes.body)).not.toContain('"phone"');
      presGuard.assertHealthy();
    } finally {
      await presCtx.close();
    }

    // 1b. 常务副会长同样只读且写操作 403
    const execCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    try {
      const execPage = await execCtx.newPage();
      const execGuard = attachPageHealthGuard(execPage);
      await loginThroughForm(execPage, 'exec_vp_demo');
      await execPage.goto('/services');
      await expect(execPage.getByTestId('services-readonly-banner')).toBeVisible();
      expect(
        (
          await sendJsonInPage(execPage, '/api/v1/services/outcomes', {
            title: '越权成果（示例）',
            outcomeDate: '2026-05-01',
            categoryCode: 'OTHER',
            summary: '越权测试',
            amountFen: null,
            parties: [{ partyType: 'GOVERNMENT', externalPartyName: '测试部门（示例）' }],
          })
        ).status,
      ).toBe(403);
      execGuard.assertHealthy();
    } finally {
      await execCtx.close();
    }

    // 2. 财务不可访问完整活动列表与 /services（API 403 + 路由拦截）
    const finCtx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
    try {
      const finPage = await finCtx.newPage();
      const finGuard = attachPageHealthGuard(finPage);
      await loginThroughForm(finPage, 'finance_demo');

      expect((await fetchJsonInPage(finPage, '/api/v1/activities')).status).toBe(403);
      expect((await fetchJsonInPage(finPage, '/api/v1/services/visits')).status).toBe(403);
      expect((await fetchJsonInPage(finPage, '/api/v1/services/requests')).status).toBe(403);
      expect((await fetchJsonInPage(finPage, '/api/v1/services/outcomes')).status).toBe(403);

      await finPage.goto('/services');
      await expect(finPage).not.toHaveURL(/\/services$/);
      finGuard.assertHealthy();
    } finally {
      await finCtx.close();
    }

    // 3. 390×844 手机端全量核心新页面零横向溢出 + 弹窗按钮完整可点
    const { ctx: mobileCtx, page: mobilePage, guard: mobileGuard } = await openChairPage(
      browser,
      MOBILE_VIEWPORT,
    );
    try {
      const mobileRoutes = [
        '/admin/roles',
        '/members/withdrawal-candidates',
        '/activities',
        `/activities/${seededActivity1Id}`,
        '/services',
        '/stats',
      ];
      for (const route of mobileRoutes) {
        await mobilePage.goto(route);
        await mobilePage.waitForLoadState('networkidle');
        await assertZeroHorizontalOverflow(mobilePage, `${route} (390x844)`);
      }

      // 在 390×844 下校验 /services 企业资源筛查 Tab 零横向溢出
      await mobilePage.goto('/services');
      await mobilePage.getByTestId('services-tab-matching').click();
      await expect(mobilePage.getByTestId('matching-enterprises-summary')).toBeVisible();
      await assertZeroHorizontalOverflow(mobilePage, '/services?tab=matching (390x844)');

      // 在 390×844 下打开 /services「登记来访接待」弹窗并校验提交按钮完整可点
      await mobilePage.getByTestId('services-tab-visits').click();
      await mobilePage.getByTestId('services-create-visit-btn').click();
      const mobileDialog = mobilePage.getByRole('dialog');
      await expect(mobileDialog).toBeVisible();
      const submitBtn = mobileDialog.getByRole('button', { name: '确认登记' });
      await submitBtn.scrollIntoViewIfNeeded();
      await expect(submitBtn).toBeVisible();
      const box = await submitBtn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width);
      await mobileDialog.getByRole('button', { name: '取消' }).click();

      mobileGuard.assertHealthy();
    } finally {
      await mobileCtx.close();
    }
  });

  test('M-04(T32): 超过 50 家企业（51 家）在 1280×800 与 390×844 均可翻页到达第 2 页末位企业与双联络入口，零溢出且会长无手机号、写入 403', async ({
    browser,
  }) => {
    const { ctx: chairCtx, page: chairPage, guard: chairGuard } = await openChairPage(
      browser,
      DESKTOP_VIEWPORT,
    );
    let presMobileCtx: BrowserContext | null = null;
    try {
      await chairPage.goto('/services');
      // 1. 确保企业总数超过 50 家（至少 51 家，兼容独立单跑 23→51 与全量连跑已有 >50 家两种状态）
      const initRes = await fetchJsonInPage<{
        data: { total: number };
      }>(chairPage, '/api/v1/services/matching-enterprises?page=1&pageSize=1');
      expect(initRes.status).toBe(200);
      const targetTotal = Math.max(51, initRes.body.data.total);
      const needCount = targetTotal - initRes.body.data.total;
      for (let i = 1; i <= needCount; i += 1) {
        const seq = String(i).padStart(2, '0');
        const created = await sendJsonInPage<{ data: { id: string } }>(
          chairPage,
          '/api/v1/members',
          {
            personName: `T32跨页会员${seq}（示例）`,
            primaryOrgName: `天津银津（示例）T32跨页企业${seq}号有限公司`,
            phone: ['139', '0000', `5${String(i).padStart(3, '0')}`].join(''),
            titleCode: 'MEMBER',
            primaryOrgUnitTypeCode: 'ENTERPRISE',
            primaryOrgIndustryCode: 'MANUFACTURING',
          },
        );
        expect(created.status).toBe(201);
      }

      const expectedTotalPages = Math.ceil(targetTotal / 50);
      expect(expectedTotalPages).toBeGreaterThanOrEqual(2);
      const expectedPage2Count = Math.min(50, targetTotal - 50);

      // 获取第 2 页排序末位企业并确保其具备 2 条会员联络入口
      const p2Check1 = await fetchJsonInPage<{
        data: {
          total: number;
          items: Array<{
            organizationId: string;
            organizationName: string;
            memberLinks: Array<{ memberId: string; memberName: string }>;
          }>;
        };
      }>(chairPage, '/api/v1/services/matching-enterprises?page=2&pageSize=50');
      expect(p2Check1.status).toBe(200);
      expect(p2Check1.body.data.total).toBe(targetTotal);
      expect(p2Check1.body.data.items).toHaveLength(expectedPage2Count);
      let tailOrg = p2Check1.body.data.items[p2Check1.body.data.items.length - 1]!;

      if (tailOrg.memberLinks.length < 2) {
        const extraMemberId = tailOrg.memberLinks.some((l) => l.memberId === maMemberId)
          ? yangMemberId
          : maMemberId;
        const linkRes = await sendJsonInPage(
          chairPage,
          `/api/v1/members/${extraMemberId}/organizations`,
          {
            organizationId: tailOrg.organizationId,
            relationType: 'AFFILIATED',
          },
        );
        expect(linkRes.status).toBe(201);

        const p2Check2 = await fetchJsonInPage<{
          data: {
            total: number;
            items: Array<{
              organizationId: string;
              organizationName: string;
              memberLinks: Array<{ memberId: string; memberName: string }>;
            }>;
          };
        }>(chairPage, '/api/v1/services/matching-enterprises?page=2&pageSize=50');
        expect(p2Check2.status).toBe(200);
        const refreshed = p2Check2.body.data.items.find(
          (item) => item.organizationId === tailOrg.organizationId,
        );
        expect(refreshed).toBeDefined();
        tailOrg = refreshed!;
      }
      expect(tailOrg.memberLinks.length).toBeGreaterThanOrEqual(2);

      // 2. 桌面端 1280×800：理事长在 /services 企业资源筛查 Tab 第 1 页 50 家 → 点「下一页」→ 第 2 页末位企业双入口可达
      await chairPage.goto('/services');
      await chairPage.getByTestId('services-tab-matching').click();
      await expect(chairPage.getByTestId('matching-enterprises-summary')).toContainText(
        `共筛选出 ${targetTotal} 家匹配企业单位`,
      );
      await expect(chairPage.getByTestId('matching-enterprises-page-info')).toContainText(
        `第 1 / ${expectedTotalPages} 页`,
      );
      await expect(
        chairPage.locator('[data-testid^="matching-enterprise-card-"]'),
      ).toHaveCount(50);
      await expect(chairPage.getByTestId('matching-enterprises-prev-btn')).toBeDisabled();
      await expect(chairPage.getByTestId('matching-enterprises-next-btn')).toBeEnabled();
      await assertZeroHorizontalOverflow(chairPage, '/services?tab=matching page 1 (1280x800)');

      await chairPage.getByTestId('matching-enterprises-next-btn').click();
      await expect(chairPage.getByTestId('matching-enterprises-page-info')).toContainText(
        `第 2 / ${expectedTotalPages} 页`,
      );
      await expect(
        chairPage.locator('[data-testid^="matching-enterprise-card-"]'),
      ).toHaveCount(expectedPage2Count);
      const desktopTailCard = chairPage.getByTestId(
        `matching-enterprise-card-${tailOrg.organizationId}`,
      );
      await expect(desktopTailCard).toBeVisible();
      await expect(desktopTailCard).toContainText(tailOrg.organizationName);
      for (const link of tailOrg.memberLinks) {
        await expect(desktopTailCard).toContainText(link.memberName);
      }
      await expect(desktopTailCard.getByRole('link', { name: /查看会员档案/ })).toHaveCount(
        tailOrg.memberLinks.length,
      );
      await assertZeroHorizontalOverflow(chairPage, '/services?tab=matching page 2 (1280x800)');

      // MIN-06(T33) 1280×800 跨 Tab 回归：企业筛查翻至第 2 页后切至「服务成果」Tab 再切回，互不串扰且「服务成果」绝不出现企业分页条
      const desktopSwitchRequests: string[] = [];
      const desktopReqListener = (req: { url: () => string }) => {
        if (req.url().includes('/api/v1/services/')) {
          desktopSwitchRequests.push(req.url());
        }
      };
      chairPage.on('request', desktopReqListener);
      await chairPage.getByTestId('services-tab-outcomes').click();
      await expect(chairPage.getByTestId('outcomes-total-count')).not.toHaveText('0 项');
      await expect(
        chairPage.getByText('会员企业 50 万元银企授信落地（示例）').first(),
      ).toBeVisible();
      await expect(chairPage.getByTestId('matching-enterprises-pagination')).toHaveCount(0);
      expect(await chairPage.locator('body').innerText()).not.toContain('家企业（每页 50 家）');
      expect(
        desktopSwitchRequests.some((u) => u.includes('/api/v1/services/matching-enterprises')),
      ).toBe(false);
      await assertZeroHorizontalOverflow(chairPage, '/services?tab=outcomes (1280x800)');

      desktopSwitchRequests.length = 0;
      await chairPage.getByTestId('services-tab-matching').click();
      await expect(chairPage.getByTestId('matching-enterprises-page-info')).toContainText(
        `第 2 / ${expectedTotalPages} 页`,
      );
      await expect(chairPage.getByTestId('matching-enterprises-pagination')).toHaveCount(1);
      await expect(desktopTailCard).toBeVisible();
      expect(
        desktopSwitchRequests.some((u) => u.includes('/api/v1/services/outcomes')),
      ).toBe(false);
      chairPage.off('request', desktopReqListener);
      await assertZeroHorizontalOverflow(chairPage, '/services?tab=matching return page 2 (1280x800)');

      // 筛选条件变化时自动重置回第 1 页，且按该企业单名会员搜索仍保留全部联络入口
      await chairPage.getByPlaceholder('搜索企业名或会员姓名').fill(tailOrg.memberLinks[0]!.memberName);
      await chairPage.getByRole('button', { name: '筛选', exact: true }).click();
      await expect(chairPage.getByTestId('matching-enterprises-page-info')).toContainText(
        '第 1 / 1 页',
      );
      await expect(desktopTailCard).toBeVisible();
      await expect(desktopTailCard.getByRole('link', { name: /查看会员档案/ })).toHaveCount(
        tailOrg.memberLinks.length,
      );
      chairGuard.assertHealthy();

      // 3. 手机端 390×844：会长只读翻页到达第 2 页、可进入会员档案、零横向溢出、零手机号、写入 403
      presMobileCtx = await browser.newContext({ viewport: MOBILE_VIEWPORT });
      const presPage = await presMobileCtx.newPage();
      const presGuard = attachPageHealthGuard(presPage);
      await loginThroughForm(presPage, 'president_demo');

      await presPage.goto('/services');
      await expect(presPage.getByTestId('services-readonly-banner')).toBeVisible();
      await presPage.getByTestId('services-tab-matching').click();
      await expect(presPage.getByTestId('matching-enterprises-page-info')).toContainText(
        `第 1 / ${expectedTotalPages} 页`,
      );
      await assertZeroHorizontalOverflow(presPage, '/services?tab=matching page 1 (390x844)');

      const nextBtn = presPage.getByTestId('matching-enterprises-next-btn');
      await nextBtn.scrollIntoViewIfNeeded();
      await nextBtn.click();
      await expect(presPage.getByTestId('matching-enterprises-page-info')).toContainText(
        `第 2 / ${expectedTotalPages} 页`,
      );
      const mobileTailCard = presPage.getByTestId(
        `matching-enterprise-card-${tailOrg.organizationId}`,
      );
      await expect(mobileTailCard).toBeVisible();
      for (const link of tailOrg.memberLinks) {
        await expect(mobileTailCard).toContainText(link.memberName);
      }
      await expect(mobileTailCard.getByRole('link', { name: /查看会员档案/ })).toHaveCount(
        tailOrg.memberLinks.length,
      );
      const mobileTailText = await mobileTailCard.innerText();
      expect(mobileTailText).not.toContain('手机：');
      expect(mobileTailText).not.toMatch(/13[89]0000\d{4}/);
      await assertZeroHorizontalOverflow(presPage, '/services?tab=matching page 2 (390x844)');

      // MIN-06(T33) 390×844 跨 Tab 回归：手机端翻至第 2 页后切至「服务成果」Tab 再切回，互不串扰且零溢出
      const mobileSwitchRequests: string[] = [];
      const mobileReqListener = (req: { url: () => string }) => {
        if (req.url().includes('/api/v1/services/')) {
          mobileSwitchRequests.push(req.url());
        }
      };
      presPage.on('request', mobileReqListener);
      await presPage.getByTestId('services-tab-outcomes').click();
      await expect(presPage.getByTestId('outcomes-total-count')).not.toHaveText('0 项');
      await expect(
        presPage.getByText('会员企业 50 万元银企授信落地（示例）').first(),
      ).toBeVisible();
      await expect(presPage.getByTestId('matching-enterprises-pagination')).toHaveCount(0);
      expect(await presPage.locator('body').innerText()).not.toContain('家企业（每页 50 家）');
      expect(
        mobileSwitchRequests.some((u) => u.includes('/api/v1/services/matching-enterprises')),
      ).toBe(false);
      await assertZeroHorizontalOverflow(presPage, '/services?tab=outcomes (390x844)');

      mobileSwitchRequests.length = 0;
      await presPage.getByTestId('services-tab-matching').click();
      await expect(presPage.getByTestId('matching-enterprises-page-info')).toContainText(
        `第 2 / ${expectedTotalPages} 页`,
      );
      await expect(presPage.getByTestId('matching-enterprises-pagination')).toHaveCount(1);
      await expect(mobileTailCard).toBeVisible();
      expect(
        mobileSwitchRequests.some((u) => u.includes('/api/v1/services/outcomes')),
      ).toBe(false);
      presPage.off('request', mobileReqListener);
      await assertZeroHorizontalOverflow(presPage, '/services?tab=matching return page 2 (390x844)');

      // 会长点开第 2 页末位企业的会员档案链接
      await mobileTailCard.getByRole('link', { name: /查看会员档案/ }).first().click();
      await expect(presPage).toHaveURL(/\/members\/[0-9a-f-]+$/);
      expect(await presPage.locator('body').innerText()).not.toMatch(/13[89]0000\d{4}/);

      // 会长写入接口严格返回 403
      const presWrite403 = await sendJsonInPage(presPage, '/api/v1/services/visits', {
        visitDate: '2026-06-01',
        partyType: 'NON_MEMBER',
        externalPartyName: '会长越权写测试（示例）',
        visitorName: '测试（示例）',
        purpose: '测试（示例）',
      });
      expect(presWrite403.status).toBe(403);
      presGuard.assertHealthy();
    } finally {
      if (presMobileCtx) await presMobileCtx.close();
      await chairCtx.close();
      // 还原测试库至干净验收基线，避免 51 家跨页临时样本污染后续 E2E 用例
      execFileSync('pnpm', ['--filter', '@chamber/api', 'exec', 'tsx', 'src/db/prepare-e2e-db.ts'], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        env: {
          ...process.env,
          APP_ENV: 'test',
          DATABASE_URL: TEST_DATABASE_URL,
          TEST_DATABASE_URL,
          DEV_SEED_PASSWORD: DEMO_PASSWORD,
        },
      });
    }
  });
});
