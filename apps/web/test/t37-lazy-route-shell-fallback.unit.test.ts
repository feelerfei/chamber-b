import type { AuthUserDto, PermissionCode } from '@chamber/contracts';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../src/App';
import { AuthContext, type AuthContextValue } from '../src/lib/auth-context';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_TSX_PATH = path.resolve(__dirname, '../src/App.tsx');

const DEMO_PERMISSIONS: readonly PermissionCode[] = [
  'workbench:read',
  'ai:use',
  'members:read',
  'services:read',
];

const DEMO_USER: AuthUserDto = {
  id: '00000000-0000-4000-8000-000000000001',
  username: 'chair_demo',
  displayName: '林致远（示例）',
  roleCode: 'COUNCIL_CHAIR',
  roleName: '理事长',
  status: 'ACTIVE',
  permissions: [...DEMO_PERMISSIONS],
  defaultRoute: '/workbench',
  lastLoginAt: '2026-12-19T08:00:00.000Z',
};

function createAuthValue(overrides?: Partial<AuthContextValue>): AuthContextValue {
  const user = overrides && 'user' in overrides ? overrides.user ?? null : DEMO_USER;
  const permissionSet = new Set<PermissionCode>(user?.permissions ?? []);
  return {
    user,
    isLoading: false,
    hasPermission: (permission) => permissionSet.has(permission),
    hasAnyPermission: (permissions) => permissions.some((p) => permissionSet.has(p)),
    setAuthUser: () => {},
    clearAuth: () => {},
    logout: async () => {},
    ...overrides,
  };
}

const NEVER_RESOLVING_PROMISE = new Promise<never>(() => {});

function SuspendingPage(): ReactElement {
  throw NEVER_RESOLVING_PROMISE;
}

function extractMainInnerHtml(html: string): string {
  const match = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/);
  return match?.[1] ?? '';
}

function extractHeaderInnerHtml(html: string): string {
  const match = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/);
  return match?.[1] ?? '';
}

describe('T37: Lazy route Suspense fallback preserves AppShell sidebar & header', () => {
  it('keeps sidebar & header mounted and shows local page loading fallback while /ai chunk is suspending', () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ['/ai'] },
        createElement(
          AuthContext.Provider,
          { value: createAuthValue() },
          createElement(AppRoutes, { aiAssistantComponent: SuspendingPage }),
        ),
      ),
    );

    // 左侧墨绿导航栏保持挂载
    expect(html).toContain('<aside');
    expect(html).toContain('aria-label="主导航"');
    expect(html).toContain('天津市宁夏商会');
    expect(html).toContain('href="/workbench"');
    expect(html).toContain('href="/ai"');
    expect(html).toContain('href="/services"');

    // 顶栏保持挂载并显示正确页面标题与当前用户
    const headerHtml = extractHeaderInnerHtml(html);
    expect(headerHtml).toContain('AI 助手');
    expect(headerHtml).toContain(DEMO_USER.displayName);

    // 右侧 <main> 内展示局部加载占位卡片
    const mainHtml = extractMainInnerHtml(html);
    expect(mainHtml).toContain('data-testid="page-loading-fallback"');
    expect(mainHtml).toContain('role="status"');
    expect(mainHtml).toContain('正在加载页面...');

    // 绝不退回无侧栏全屏会话加载文案
    expect(html).not.toContain('正在加载会话信息...');
  });

  it('keeps sidebar & header mounted and shows local page loading fallback while /services chunk is suspending', () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ['/services'] },
        createElement(
          AuthContext.Provider,
          { value: createAuthValue() },
          createElement(AppRoutes, { servicesComponent: SuspendingPage }),
        ),
      ),
    );

    // 左侧墨绿导航栏保持挂载
    expect(html).toContain('<aside');
    expect(html).toContain('aria-label="主导航"');
    expect(html).toContain('天津市宁夏商会');
    expect(html).toContain('href="/workbench"');
    expect(html).toContain('href="/ai"');
    expect(html).toContain('href="/services"');

    // 顶栏保持挂载并显示正确页面标题与当前用户
    const headerHtml = extractHeaderInnerHtml(html);
    expect(headerHtml).toContain('来访与服务');
    expect(headerHtml).toContain(DEMO_USER.displayName);

    // 右侧 <main> 内展示局部加载占位卡片
    const mainHtml = extractMainInnerHtml(html);
    expect(mainHtml).toContain('data-testid="page-loading-fallback"');
    expect(mainHtml).toContain('role="status"');
    expect(mainHtml).toContain('正在加载页面...');

    // 绝不退回无侧栏全屏会话加载文案
    expect(html).not.toContain('正在加载会话信息...');
  });

  it('still renders session LoadingScreen when auth isLoading is true', () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ['/ai'] },
        createElement(
          AuthContext.Provider,
          { value: createAuthValue({ user: null, isLoading: true }) },
          createElement(AppRoutes),
        ),
      ),
    );

    expect(html).toContain('正在加载会话信息...');
    expect(html).not.toContain('正在加载页面...');
  });

  it('static guard: App.tsx keeps React.lazy() for /ai & /services and no <Suspense> uses LoadingScreen', () => {
    const src = readFileSync(APP_TSX_PATH, 'utf8');

    expect(src).toMatch(/const AiAssistantPage\s*=\s*lazy\(/);
    expect(src).toMatch(/const ServicesPage\s*=\s*lazy\(/);

    const suspenseBlocks = src.match(/<Suspense\b[\s\S]*?<\/Suspense>/g) ?? [];
    expect(suspenseBlocks.length).toBeGreaterThanOrEqual(2);
    for (const block of suspenseBlocks) {
      expect(block, `Unexpected LoadingScreen in Suspense block: ${block}`).not.toContain(
        'LoadingScreen',
      );
      expect(block).toContain('PageLoadingFallback');
    }
  });
});
