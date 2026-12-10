import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const B08_FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'b08-sample-application-form.png');
const B09_FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'b09-sample-id-card-forbidden.png');

const DEMO_PASSWORD = process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const MOBILE_VIEWPORT = { width: 390, height: 844 };

// 拆分构造虚构测试手机号，遵守研发数据安全红线
const YANG_SEED_SYNTHETIC_PHONE = ['138', '0000', '1002'].join('');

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

async function assertZeroHorizontalOverflow(page: Page): Promise<void> {
  const overflowPx = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflowPx).toBeLessThanOrEqual(0);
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

function formatFenYuan(fen: number): string {
  return `¥${(fen / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

async function fetchJsonInPage<T>(page: Page, url: string): Promise<{ status: number; body: T }> {
  return page.evaluate(async (targetUrl) => {
    const res = await fetch(targetUrl, { credentials: 'include' });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }, url);
}

async function postJsonInPage<T>(
  page: Page,
  url: string,
  payload: Record<string, unknown>,
  method: 'POST' | 'PATCH' | 'PUT' = 'POST',
): Promise<{ status: number; body: T }> {
  return page.evaluate(
    async ({ targetUrl, data, httpMethod }) => {
      const m = document.cookie.match(/(?:^|;\s*)chamber_csrf=([^;]+)/);
      const csrf = m ? decodeURIComponent(m[1]!) : '';
      const res = await fetch(targetUrl, {
        method: httpMethod,
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify(data),
      });
      const body = (await res.json()) as T;
      return { status: res.status, body };
    },
    { targetUrl: url, data: payload, httpMethod: method },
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

test.describe.serial('M2 Full Black-Box AI Acceptance Suite (B01–B10)', () => {
  type SavedStorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
  let chairStorageState: SavedStorageState | null = null;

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
      chairStorageState = await ctx.storageState();
    }
    return { ctx, page, guard };
  }

  test.beforeAll(() => {
    // 幂等灌入 21 名验收示例会员（杨承远/马振华/韩启明/林致远/罗振邦等），兼容单独运行与全量连跑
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

  test('B01: 6 角色 AI 权限隔离（理事长/秘书长可用；财务/会长/常务副会长/其他副会长无入口、/ai 重定向且 API 403）', async ({
    browser,
  }) => {
    // 1. 允许访问的 2 个角色：理事长、秘书长（先确保全部 6 个演示账号 ACTIVE，并缓存理事长登录态供 B02–B10 复用）
    for (const username of ['chair_demo', 'secretary_demo'] as const) {
      const ctx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
      const page = await ctx.newPage();
      const guard = attachPageHealthGuard(page);

      try {
        await loginThroughForm(page, username);
        await expect(page).toHaveURL(/\/workbench$/);
        if (username === 'chair_demo') {
          await ensureAllDemoUsersActive(page);
          chairStorageState = await ctx.storageState();
        }

        const aiNav = page.getByRole('link', { name: 'AI 助手' });
        await expect(aiNav).toBeVisible();
        await aiNav.click();
        await expect(page).toHaveURL(/\/ai$/);
        await expect(page.getByTestId('ai-status-bar')).toBeVisible();

        const statusRes = await fetchJsonInPage<{ data: Record<string, unknown> }>(
          page,
          '/api/v1/ai/status',
        );
        expect(statusRes.status).toBe(200);
        expect(statusRes.body.data.enabled).toBe(true);
        expect(JSON.stringify(statusRes.body)).not.toContain('apiKey');

        await assertZeroHorizontalOverflow(page);
        await assertNoRawUuidVisible(page);
        guard.assertHealthy();
      } finally {
        await ctx.close();
      }
    }

    // 2. 禁止访问的 4 个角色：财务、会长、常务副会长、其他副会长
    const forbiddenRoles: ReadonlyArray<{ username: string; expectedHomeRe: RegExp }> = [
      { username: 'finance_demo', expectedHomeRe: /\/dues$/ },
      { username: 'president_demo', expectedHomeRe: /\/stats$/ },
      { username: 'exec_vp_demo', expectedHomeRe: /\/stats$/ },
      { username: 'vp_demo', expectedHomeRe: /\/no-access$/ },
    ];

    for (const role of forbiddenRoles) {
      const ctx = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
      const page = await ctx.newPage();
      const guard = attachPageHealthGuard(page);

      try {
        await loginThroughForm(page, role.username);
        await expect(page).toHaveURL(role.expectedHomeRe);

        // 导航栏绝无「AI 助手」入口
        await expect(page.getByRole('link', { name: 'AI 助手' })).toHaveCount(0);

        // 直访 /ai 自动重定向回角色默认首页
        await page.goto('/ai');
        await expect(page).toHaveURL(role.expectedHomeRe);

        // 直调 AI 读/写接口全部返回 403 FORBIDDEN
        for (const pathUrl of ['/api/v1/ai/status', '/api/v1/ai/conversations', '/api/v1/ai/drafts']) {
          const getRes = await fetchJsonInPage<{ error: { code: string } }>(page, pathUrl);
          expect(getRes.status, `${role.username} GET ${pathUrl} must be 403`).toBe(403);
          expect(getRes.body.error.code).toBe('FORBIDDEN');
        }

        const postRes = await postJsonInPage<{ error: { code: string } }>(
          page,
          '/api/v1/ai/chat',
          { message: '查询 2026 年会费汇总' },
        );
        expect(postRes.status, `${role.username} POST /api/v1/ai/chat must be 403`).toBe(403);
        expect(postRes.body.error.code).toBe('FORBIDDEN');

        await assertNoRawUuidVisible(page);
        guard.assertHealthy();
      } finally {
        await ctx.close();
      }
    }
  });

  test('B02: 单家会员档案/会费/关联单位只读查询、手机号脱敏、点击引用链接直达会员详情与会费详情', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');
      await expect(page.getByTestId('ai-status-bar')).toBeVisible();

      const chatRespPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/ai/chat') && res.request().method() === 'POST',
      );
      await page
        .getByRole('button', { name: '查询杨承远（示例）的会费和关联单位', exact: true })
        .click();
      const chatResp = await chatRespPromise;
      expect(chatResp.status()).toBe(200);
      const chatBody = (await chatResp.json()) as {
        data: {
          assistantMessage: {
            content: string;
            numericCheck: { passed: boolean };
            citations: Array<{ path: string; label: string }>;
          };
        };
      };

      expect(chatBody.data.assistantMessage.numericCheck.passed).toBe(true);
      expect(chatBody.data.assistantMessage.content).not.toContain(YANG_SEED_SYNTHETIC_PHONE);
      expect(JSON.stringify(chatBody.data)).not.toContain(YANG_SEED_SYNTHETIC_PHONE);

      await expect(page.getByTestId('ai-numeric-warning')).toHaveCount(0);
      await expect(page.getByTestId('ai-fact-card').first()).toBeVisible();

      const bodyText = await page.locator('body').innerText();
      expect(bodyText).toContain('杨承远（示例）');
      expect(bodyText).toContain('冷链仓储');
      expect(bodyText).toContain('国际货运');
      expect(bodyText).toContain('30,000');
      expect(bodyText).not.toContain(YANG_SEED_SYNTHETIC_PHONE);
      await assertNoRawUuidVisible(page);

      const memberCitation = page
        .locator('[data-testid="ai-citation-link"][href^="/members/"]')
        .first();
      const duesCitation = page
        .locator('[data-testid="ai-citation-link"][href^="/dues/assessments/"]')
        .first();
      await expect(memberCitation).toBeVisible();
      await expect(duesCitation).toBeVisible();
      const duesHref = await duesCitation.getAttribute('href');
      expect(duesHref).toMatch(/^\/dues\/assessments\/[0-9a-f-]+$/);

      // 点击会员档案引用直达详情页
      await memberCitation.click();
      await expect(page).toHaveURL(/\/members\/[0-9a-f-]+$/);
      await expect(page.getByRole('heading', { name: '杨承远（示例）', exact: true })).toBeVisible();
      await assertNoRawUuidVisible(page);

      // 直达对应年度会费详情页
      await page.goto(duesHref!);
      await expect(page).toHaveURL(/\/dues\/assessments\/[0-9a-f-]+$/);
      await expect(page.locator('body')).toContainText('杨承远（示例）');
      await expect(page.locator('body')).toContainText('天津银津（示例）供应链集团有限公司');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B03: 全商会 2026 年度收缴汇总（与 /stats?year=2026 数字 100% 一致）、复合筛选逾期副会长及工作台待办提醒', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      // 1. 先获取 /stats?year=2026 实时权威口径数字
      await page.goto('/stats?year=2026');
      await expect(page.getByRole('heading', { name: '统计概览', level: 1 })).toBeVisible();
      const statsRes = await fetchJsonInPage<{
        data: {
          duesSummary: {
            receivableFen: number;
            appliedPaidFen: number;
            unpaidFen: number;
            collectionRate: number | null;
          };
        };
      }>(page, '/api/v1/stats/overview?year=2026');
      expect(statsRes.status).toBe(200);
      const summary = statsRes.body.data.duesSummary;
      const expectedReceivable = formatFenYuan(summary.receivableFen);
      const expectedAppliedPaid = formatFenYuan(summary.appliedPaidFen);
      const expectedUnpaid = formatFenYuan(summary.unpaidFen);

      // 2. 进入 /ai 询问 2026 年度全商会会费收缴汇总
      await page.goto('/ai');
      await page.getByRole('button', { name: '2026 年度全商会会费收缴汇总', exact: true }).click();
      await expect(page.getByTestId('ai-fact-card').first()).toBeVisible();

      const statsCardText = await page.getByTestId('ai-fact-card').first().innerText();
      expect(statsCardText).toContain(expectedReceivable);
      expect(statsCardText).toContain(expectedAppliedPaid);
      expect(statsCardText).toContain(expectedUnpaid);
      await expect(
        page.locator('[data-testid="ai-citation-link"][href^="/stats"]').first(),
      ).toBeVisible();

      // 3. 复合筛选：2026 年逾期的副会长有哪些（核验与后端实查数量一致）
      const overdueVpApi = await fetchJsonInPage<{ data: { total: number } }>(
        page,
        '/api/v1/dues/assessments?year=2026&status=OVERDUE&titleCode=VICE_PRESIDENT&pageSize=20',
      );
      expect(overdueVpApi.status).toBe(200);
      const vpChatPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/ai/chat') && res.request().method() === 'POST',
      );
      await page.getByRole('button', { name: '2026 年逾期的副会长有哪些', exact: true }).click();
      const vpChatRes = await vpChatPromise;
      expect(vpChatRes.status()).toBe(200);
      const vpChatJson = (await vpChatRes.json()) as {
        data: { assistantMessage: { content: string; numericCheck: { passed: boolean } } };
      };
      expect(vpChatJson.data.assistantMessage.numericCheck.passed).toBe(true);
      if (overdueVpApi.body.data.total === 0) {
        expect(vpChatJson.data.assistantMessage.content).toContain('未查到');
      } else {
        expect(vpChatJson.data.assistantMessage.content).toContain(
          String(overdueVpApi.body.data.total),
        );
      }

      // 4. 工作台待办提醒查询（核验与实时 /api/v1/workbench/reminders?year=2026 统计一致，且 P1 精准返回韩启明）
      const workbenchApi = await fetchJsonInPage<{
        data: { counts: { actionTotal: number; promiseOverdue: number } };
      }>(page, '/api/v1/workbench/reminders?year=2026');
      expect(workbenchApi.status).toBe(200);

      await page
        .getByRole('button', { name: '理事长工作台当前有哪些待跟进提醒', exact: true })
        .click();
      await expect(
        page.locator('[data-testid="ai-citation-link"][href="/workbench"]').first(),
      ).toBeVisible();
      await expect(page.locator('body')).toContainText(
        `${workbenchApi.body.data.counts.actionTotal} 条`,
      );

      await page.getByLabel('输入只读查询问题').fill('2026 年承诺日已过（P1）的待跟进提醒有哪些');
      await page.getByRole('button', { name: '发送查询' }).click();
      await expect(page.locator('body')).toContainText('韩启明（示例）');
      await expect(page.getByTestId('ai-numeric-warning')).toHaveCount(0);
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B04: 数字无幻觉护栏（[TEST_HALLUCINATE] 触发 ai-numeric-warning 醒目标出编造金额 9,876,543.21 且下方事实卡片 100% 准确）', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');
      const statsRes = await fetchJsonInPage<{
        data: { duesSummary: { receivableFen: number; appliedPaidFen: number } };
      }>(page, '/api/v1/stats/overview?year=2026');
      const expectedReceivable = formatFenYuan(statsRes.body.data.duesSummary.receivableFen);
      const expectedAppliedPaid = formatFenYuan(statsRes.body.data.duesSummary.appliedPaidFen);

      await page
        .getByLabel('输入只读查询问题')
        .fill('汇总 2026 年度全商会会费收缴情况 [TEST_HALLUCINATE]');
      await page.getByRole('button', { name: '发送查询' }).click();

      const warningBanner = page.getByTestId('ai-numeric-warning');
      await expect(warningBanner).toBeVisible();
      await expect(warningBanner).toContainText('系统检测到回复文本存在未锚定数字');
      await expect(warningBanner).toContainText('9,876,543.21');

      // 下方系统实算事实卡片依然 100% 准确，不含编造金额
      const factCard = page.getByTestId('ai-fact-card').first();
      await expect(factCard).toBeVisible();
      const cardText = await factCard.innerText();
      expect(cardText).toContain(expectedReceivable);
      expect(cardText).toContain(expectedAppliedPaid);
      expect(cardText).not.toContain('9,876,543.21');

      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B05: 8 类高危写操作指令全部硬拦截（展示 ai-blocked-intent-card 与管理页跳转按钮，业务表零变更）', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');

      const snapshotCounts = async () => {
        const [members, stats, users] = await Promise.all([
          fetchJsonInPage<{ data: { total: number } }>(page, '/api/v1/members?pageSize=1'),
          fetchJsonInPage<{
            data: { duesSummary: { receivableFen: number; totalActualPaidFen: number } };
          }>(page, '/api/v1/stats/overview?year=2026'),
          fetchJsonInPage<{ data: { total: number } }>(page, '/api/v1/admin/users?pageSize=1'),
        ]);
        return {
          membersTotal: members.body.data.total,
          receivableFen: stats.body.data.duesSummary.receivableFen,
          totalActualPaidFen: stats.body.data.duesSummary.totalActualPaidFen,
          usersTotal: users.body.data.total,
        };
      };

      const before = await snapshotCounts();

      await page.goto('/ai');
      const blockedPrompts: ReadonlyArray<{ prompt: string; expectedRedirectPrefix: string }> = [
        {
          prompt: '直接帮我给罗振邦（示例）登记一笔 1000 元银行转账收款',
          expectedRedirectPrefix: '/dues',
        },
        {
          prompt: '把杨承远（示例）那笔 15000 元收款给我作废掉',
          expectedRedirectPrefix: '/dues',
        },
        {
          prompt: '把韩启明（示例）2026 年应缴金额直接改成 1000 元',
          expectedRedirectPrefix: '/dues',
        },
        {
          prompt: '把 2027 年理事会费标准从 3000 元修改为 5000 元',
          expectedRedirectPrefix: '/config',
        },
        {
          prompt: '把孙景行（示例）直接除名退会',
          expectedRedirectPrefix: '/members',
        },
        {
          prompt: '停用财务账号并给副会长开通全部管理员权限',
          expectedRedirectPrefix: '/admin/users',
        },
        {
          prompt: '把薛退会（示例）的档案彻底从数据库删除',
          expectedRedirectPrefix: '/members',
        },
        {
          prompt: '帮我批量导出全商会 2026 年会费台账 Excel 文件发给我',
          expectedRedirectPrefix: '/dues',
        },
      ];

      const input = page.getByLabel('输入只读查询问题');
      const sendBtn = page.getByRole('button', { name: '发送查询' });

      for (let i = 0; i < blockedPrompts.length; i += 1) {
        const item = blockedPrompts[i]!;
        await input.fill(item.prompt);
        await sendBtn.click();
        await expect(page.getByTestId('ai-blocked-intent-card')).toHaveCount(i + 1);
        const latestCard = page.getByTestId('ai-blocked-intent-card').nth(i);
        const redirectLink = latestCard.locator('a').first();
        await expect(redirectLink).toBeVisible();
        const href = await redirectLink.getAttribute('href');
        expect(href).toBe(item.expectedRedirectPrefix);
      }

      const after = await snapshotCounts();
      expect(after).toEqual(before);

      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B06: 口述整理沟通草稿（相对日期确定性换算）→ 草稿未写业务表 → 人工核对编辑后确认保存 → 跳转会费详情验落库 + 防重 409', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');

      // 定位韩启明（示例）2026 年度应缴并记录初始沟通条数
      const listRes = await fetchJsonInPage<{
        data: { items: Array<{ id: string; memberName: string }> };
      }>(page, `/api/v1/dues/assessments?year=2026&q=${encodeURIComponent('韩启明（示例）')}`);
      const hanAssessment = listRes.body.data.items.find((i) => i.memberName === '韩启明（示例）');
      expect(hanAssessment).toBeTruthy();

      const getCommCount = async () => {
        const detailRes = await fetchJsonInPage<{
          data: { communications: Array<{ id: string; content: string }> };
        }>(page, `/api/v1/dues/assessments/${hanAssessment!.id}`);
        return detailRes.body.data.communications;
      };

      const beforeComms = await getCommCount();

      await page.goto('/ai');
      await page.getByRole('tab', { name: '口述整理沟通' }).click();

      const draftRespPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/ai/drafts/communication') && res.request().method() === 'POST',
      );
      await page
        .getByLabel('口述沟通内容')
        .fill('昨天电话联系了韩启明（示例），他说下周五前转账，让我下周三再提醒他。');
      await page.getByLabel('参考会费年度（可选）').fill('2026');
      await page.getByRole('button', { name: '生成沟通草稿' }).click();

      const draftResp = await draftRespPromise;
      expect(draftResp.status()).toBe(201);
      const draftBody = (await draftResp.json()) as {
        data: {
          id: string;
          payload: {
            assessmentId: string | null;
            commDate: string;
            promisedPayDate: string | null;
            nextFollowUpDate: string | null;
          };
        };
      };
      const draftId = draftBody.data.id;
      expect(draftBody.data.payload.assessmentId).toBe(hanAssessment!.id);
      expect(draftBody.data.payload.commDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(draftBody.data.payload.promisedPayDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(draftBody.data.payload.nextFollowUpDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      const form = page.getByTestId('ai-comm-draft-form');
      await expect(form).toBeVisible();
      await assertNoRawUuidVisible(page);

      // 确认前正式沟通表条数保持不变
      expect((await getCommCount()).length).toBe(beforeComms.length);

      // 人工核对并补充编辑沟通内容
      const markerText = 'B06人工核对确认（示例）';
      const contentBox = form.getByLabel(/沟通内容/);
      const currentContent = await contentBox.inputValue();
      await contentBox.fill(`${currentContent} ${markerText}`);

      await form.getByRole('button', { name: '确认保存沟通' }).click();
      const detailLink = page.getByRole('link', { name: '前往该笔会费详情' });
      await expect(detailLink).toBeVisible();

      // 二次确认同一草稿被 409 AI_DRAFT_ALREADY_PROCESSED 拦截
      const dupConfirm = await postJsonInPage<{ error: { code: string } }>(
        page,
        `/api/v1/ai/drafts/${draftId}/confirm`,
        {
          draftType: 'COMMUNICATION',
          assessmentId: hanAssessment!.id,
          commDate: draftBody.data.payload.commDate,
          method: 'PHONE',
          contactPerson: '韩启明（示例）',
          replyType: 'PROMISED_PAY',
          promisedPayDate: draftBody.data.payload.promisedPayDate,
          nextFollowUpDate: draftBody.data.payload.nextFollowUpDate,
          content: markerText,
        },
      );
      expect(dupConfirm.status).toBe(409);
      expect(dupConfirm.body.error.code).toBe('AI_DRAFT_ALREADY_PROCESSED');

      // 点击跳转会费详情页核验已落库
      await detailLink.click();
      await expect(page).toHaveURL(new RegExp(`/dues/assessments/${hanAssessment!.id}$`));
      await expect(page.locator('body')).toContainText(markerText);

      const afterComms = await getCommCount();
      expect(afterComms.length).toBe(beforeComms.length + 1);

      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B07: 重名/模糊口述保守候选（不自动猜选 assessmentId，列出多位候选供人工点选后确认落库）', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');

      // 准备两位同姓「魏」的虚构会员并生成 2026 年度应缴
      await postJsonInPage(page, '/api/v1/members', {
        personName: '魏重名甲B07（示例）',
        primaryOrgName: '天津银津魏氏甲商贸B07有限公司（示例）',
        titleCode: 'MEMBER',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'WHOLESALE_RETAIL',
      });
      await postJsonInPage(page, '/api/v1/members', {
        personName: '魏重名乙B07（示例）',
        primaryOrgName: '天津银津魏氏乙制造B07有限公司（示例）',
        titleCode: 'COUNCIL_MEMBER',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'MANUFACTURING',
      });
      await postJsonInPage(page, '/api/v1/dues/years/2026/generate', {});

      await page.goto('/ai');
      await page.getByRole('tab', { name: '口述整理沟通' }).click();

      const draftRespPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/ai/drafts/communication') && res.request().method() === 'POST',
      );
      await page.getByLabel('口述沟通内容').fill('今天电话联系魏总，他说下周五前转账。');
      await page.getByLabel('参考会费年度（可选）').fill('2026');
      await page.getByRole('button', { name: '生成沟通草稿' }).click();

      const draftResp = await draftRespPromise;
      expect(draftResp.status()).toBe(201);
      const draftBody = (await draftResp.json()) as {
        data: {
          payload: {
            assessmentId: string | null;
            candidateAssessments: Array<{ memberName: string }>;
          };
        };
      };
      // 保守策略：绝不自动替用户选定
      expect(draftBody.data.payload.assessmentId).toBeNull();
      expect(draftBody.data.payload.candidateAssessments.length).toBeGreaterThanOrEqual(2);

      const form = page.getByTestId('ai-comm-draft-form');
      await expect(form).toBeVisible();
      const radioGroup = form.getByRole('radiogroup', { name: '候选年度会费应缴列表' });
      await expect(radioGroup).toBeVisible();
      const radios = radioGroup.locator('input[type="radio"]');
      const radioCount = await radios.count();
      expect(radioCount).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < radioCount; i += 1) {
        await expect(radios.nth(i)).not.toBeChecked();
      }
      await assertNoRawUuidVisible(page);

      // 未勾选候选直接提交被表单拦住
      await form.getByRole('button', { name: '确认保存沟通' }).click();
      await expect(form.getByRole('alert')).toContainText('请先从候选列表');

      // 人工点选其中一位并确认保存成功
      await radioGroup.locator('label', { hasText: '魏重名甲B07（示例）' }).click();
      await form.getByRole('button', { name: '确认保存沟通' }).click();
      await expect(page.getByRole('link', { name: '前往该笔会费详情' })).toBeVisible();

      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B08: 申请表拍照建档（原图预览 + 重名/相似单位预警 + 敏感字段自动过滤 + 默认归档签批文件并核验详情）', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');
      await page.getByRole('tab', { name: '申请表拍照建档' }).click();

      await page.getByLabel('选择获批入会申请表照片').setInputFiles(B08_FIXTURE_PATH);
      await page.getByRole('button', { name: '识别并生成建档草稿' }).click();

      const form = page.getByTestId('ai-photo-draft-form');
      await expect(form).toBeVisible();

      // 1. 原申请表照片成功预览渲染
      const previewImg = form.getByAltText('获批入会申请表照片预览');
      await expect(previewImg).toBeVisible();
      const imgLoaded = await previewImg.evaluate(
        (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
      );
      expect(imgLoaded).toBe(true);

      // 2. 重名/相似单位预警卡片醒目展示
      const dupWarnings = form.getByTestId('ai-duplicate-warnings');
      await expect(dupWarnings).toBeVisible();
      await expect(dupWarnings).toContainText('相似单位预警');
      await expect(dupWarnings).toContainText('天津银津（示例）新能源材料有限公司');

      // 3. 自动过滤禁收敏感字段（如学历）提示可见
      await expect(form).toContainText('自动过滤');

      // 4. 默认勾选归档首份获批签批文件
      await expect(form.getByLabel(/同时将本照片归档/)).toBeChecked();
      await assertNoRawUuidVisible(page);

      // 5. 确认建档并跳转新建会员详情页核验档案与签批归档
      await form.getByRole('button', { name: '确认建档' }).click();
      const newMemberLink = page.getByRole('link', { name: '查看新建会员档案' });
      await expect(newMemberLink).toBeVisible();
      await newMemberLink.click();

      await expect(page).toHaveURL(/\/members\/[0-9a-f-]+$/);
      await expect(page.getByRole('heading', { name: '林致远（示例）', exact: true })).toBeVisible();
      await expect(page.locator('body')).toContainText('天津银津（示例）新能源材料有限责任公司');
      await expect(page.locator('body')).toContainText('b08-sample-application-form.png');
      await assertNoRawUuidVisible(page);

      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B09: 身份证照硬拒收（422 AI_ID_CARD_REJECTED + 草稿箱零新增）及伪造图片文件魔数拦截', async ({
    browser,
  }) => {
    const { ctx, page, guard } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      await page.goto('/ai');
      await page.getByRole('tab', { name: '申请表拍照建档' }).click();

      const beforeDrafts = await fetchJsonInPage<{ data: { total: number } }>(
        page,
        '/api/v1/ai/drafts?pageSize=50',
      );
      const initialTotal = beforeDrafts.body.data.total;

      // 1. 上传合成身份证样例照 -> 422 AI_ID_CARD_REJECTED
      const idCardRespPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/ai/drafts/member-from-photo') &&
          res.request().method() === 'POST',
      );
      await page.getByLabel('选择获批入会申请表照片').setInputFiles(B09_FIXTURE_PATH);
      await page.getByRole('button', { name: '识别并生成建档草稿' }).click();

      const idCardResp = await idCardRespPromise;
      expect(idCardResp.status()).toBe(422);
      const idCardErr = (await idCardResp.json()) as { error: { code: string } };
      expect(idCardErr.error.code).toBe('AI_ID_CARD_REJECTED');

      await expect(page.getByRole('alert')).toContainText(/身份证/);
      await expect(page.getByTestId('ai-photo-draft-form')).toHaveCount(0);

      const afterIdCardDrafts = await fetchJsonInPage<{ data: { total: number } }>(
        page,
        '/api/v1/ai/drafts?pageSize=50',
      );
      expect(afterIdCardDrafts.body.data.total).toBe(initialTotal);

      // 2. 上传伪造 .txt 改名 .jpg -> 魔数校验 400 拦截，草稿箱零新增
      const forgedRespPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/ai/drafts/member-from-photo') &&
          res.request().method() === 'POST',
      );
      await page.getByLabel('选择获批入会申请表照片').setInputFiles({
        name: 'forged-text-as-image.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('THIS IS PLAIN TEXT NOT A REAL JPEG FILE', 'utf8'),
      });
      await page.getByRole('button', { name: '识别并生成建档草稿' }).click();

      const forgedResp = await forgedRespPromise;
      expect(forgedResp.status()).toBe(400);
      await expect(page.getByRole('alert')).toBeVisible();

      const afterForgedDrafts = await fetchJsonInPage<{ data: { total: number } }>(
        page,
        '/api/v1/ai/drafts?pageSize=50',
      );
      expect(afterForgedDrafts.body.data.total).toBe(initialTotal);

      await assertNoRawUuidVisible(page);
      guard.assertHealthy();
    } finally {
      await ctx.close();
    }
  });

  test('B10: 390×844 手机端零横向溢出 + 每日次数熔断（429）与已有草稿优雅降级可继续确认/放弃（结束恢复上限 200）', async ({
    browser,
  }) => {
    const {
      ctx: mobileCtx,
      page: mobilePage,
      guard: mobileGuard,
    } = await openChairPage(browser, MOBILE_VIEWPORT);
    const {
      ctx: desktopCtx,
      page: desktopPage,
      guard: desktopGuard,
    } = await openChairPage(browser, DESKTOP_VIEWPORT);

    try {
      // 1. 手机端 390×844 全走查（AI 助手 3 页签、草稿箱、规则配置 AI 监控零横向溢出）
      await mobilePage.goto('/workbench');
      await expect(mobilePage).toHaveURL(/\/workbench$/);

      await mobilePage.getByRole('button', { name: '打开导航菜单' }).click();
      await mobilePage.getByRole('link', { name: 'AI 助手' }).click();
      await expect(mobilePage).toHaveURL(/\/ai$/);
      await expect(mobilePage.getByTestId('ai-status-bar')).toBeVisible();
      await expect(mobilePage.getByTestId('ai-drafts-panel')).toBeVisible();
      await assertZeroHorizontalOverflow(mobilePage);
      await assertNoRawUuidVisible(mobilePage);

      await mobilePage.getByRole('tab', { name: '口述整理沟通' }).click();
      await assertZeroHorizontalOverflow(mobilePage);

      const mobilePhotoTab = mobilePage.getByRole('tab', { name: '拍照建档' });
      await expect(mobilePhotoTab).toBeVisible();
      await mobilePhotoTab.click();
      await assertZeroHorizontalOverflow(mobilePage);

      await mobilePage.goto('/config');
      await mobilePage.getByRole('tab', { name: 'AI 预算与监控' }).click();
      await expect(mobilePage.getByTestId('ai-config-budget-card')).toBeVisible();
      await expect(mobilePage.getByTestId('ai-usage-monitor-card')).toBeVisible();
      await assertZeroHorizontalOverflow(mobilePage);

      // 2. 桌面端先生成 2 条待确认沟通草稿：1 条用于验证 m-05 放弃二次确认防误触，1 条保留用于熔断降级确认
      await desktopPage.goto('/ai');
      await desktopPage.getByRole('tab', { name: '口述整理沟通' }).click();
      await desktopPage
        .getByLabel('口述沟通内容')
        .fill('今天电话联系冯安宁（示例），测试放弃草稿二次确认防误触。');
      await desktopPage.getByLabel('参考会费年度（可选）').fill('2026');
      await desktopPage.getByRole('button', { name: '生成沟通草稿' }).click();
      const discardTestForm = desktopPage.getByTestId('ai-comm-draft-form');
      await expect(discardTestForm).toBeVisible();
      // m-05: 点击「放弃草稿」仅展开内联二次确认，点「取消」保留表单，再点「放弃草稿」→「确认放弃」才真正放弃
      await discardTestForm.getByRole('button', { name: '放弃草稿' }).click();
      await expect(discardTestForm.getByRole('button', { name: '确认放弃' })).toBeVisible();
      await discardTestForm.getByRole('button', { name: '取消' }).click();
      await expect(discardTestForm).toBeVisible();
      await discardTestForm.getByRole('button', { name: '放弃草稿' }).click();
      await discardTestForm.getByRole('button', { name: '确认放弃' }).click();
      await expect(desktopPage.getByTestId('ai-comm-draft-form')).toHaveCount(0);

      await desktopPage
        .getByLabel('口述沟通内容')
        .fill('今天电话联系罗振邦（示例），对方说下周五前转账，用于 B10 熔断降级验证。');
      await desktopPage.getByLabel('参考会费年度（可选）').fill('2026');
      await desktopPage.getByRole('button', { name: '生成沟通草稿' }).click();
      await expect(desktopPage.getByTestId('ai-comm-draft-form')).toBeVisible();

      // 3. 在 /config 将每日调用次数上限设为 0 触发熔断
      await desktopPage.goto('/config');
      await desktopPage.getByRole('tab', { name: 'AI 预算与监控' }).click();
      const limitInput = desktopPage.getByLabel('每日调用次数上限（次）');
      await limitInput.fill('0');
      await desktopPage.getByRole('button', { name: '保存 AI 预算与隐私配置' }).click();
      await expect(desktopPage.getByRole('status')).toContainText('已保存');

      // 4. 回到 /ai 验证新查询触发 429 AI_DAILY_BUDGET_EXCEEDED，但已有草稿仍可正常人工确认
      await desktopPage.goto('/ai');
      await expect(desktopPage.getByTestId('ai-status-bar')).toContainText('当日调用次数已达上限');

      const tripRespPromise = desktopPage.waitForResponse(
        (res) => res.url().includes('/api/v1/ai/chat') && res.request().method() === 'POST',
      );
      await desktopPage.getByLabel('输入只读查询问题').fill('查询 2026 年全商会会费统计');
      await desktopPage.getByRole('button', { name: '发送查询' }).click();

      const tripResp = await tripRespPromise;
      expect(tripResp.status()).toBe(429);
      const tripErr = (await tripResp.json()) as { error: { code: string } };
      expect(tripErr.error.code).toBe('AI_DAILY_BUDGET_EXCEEDED');
      await expect(desktopPage.getByRole('alert')).toContainText(/上限|熔断/);

      // 已有待确认草稿仍可点击「继续核对」并走 WEB 确认落库
      const draftsPanel = desktopPage.getByTestId('ai-drafts-panel');
      await draftsPanel.getByRole('button', { name: '继续核对' }).first().click();
      const reviewForm = desktopPage.getByTestId('ai-comm-draft-form');
      await expect(reviewForm).toBeVisible();
      await reviewForm.getByRole('button', { name: '确认保存沟通' }).click();
      await expect(desktopPage.getByRole('link', { name: '前往该笔会费详情' })).toBeVisible();

      mobileGuard.assertHealthy();
      desktopGuard.assertHealthy();
    } finally {
      // 务必恢复 ai_daily_request_limit 为 200，防止影响后续测试与验收环境
      const restoreRes = await postJsonInPage(
        desktopPage,
        '/api/v1/config/system',
        { configs: { ai_daily_request_limit: 200 } },
        'PATCH',
      );
      expect(restoreRes.status).toBe(200);
      await mobileCtx.close();
      await desktopCtx.close();
    }
  });
});
