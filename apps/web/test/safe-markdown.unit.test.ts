import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SafeMarkdown } from '../src/components/ai/SafeMarkdown.js';
import { parseSafeMarkdownBlocks } from '../src/components/ai/safe-markdown-parser.js';

describe('T16 BUG-01: SafeMarkdown zero-dependency JSX renderer & XSS defense', () => {
  it('renders headings, bold, italic, inline code, lists, blockquote, divider, code block, and GFM table', () => {
    const markdown = [
      '# 2026 年度会费报告',
      '## 应收实收汇总',
      '### 核心指标',
      '#### 明细说明',
      '重点关注：**应收 ¥50,000.00**、*逾期 3 条* 与 `status=OVERDUE`。',
      '',
      '- 无序条目一：**重要提醒**',
      '* 无序条目二：`PAID`',
      '',
      '1. 第一步核对回单',
      '2. 第二步人工确认',
      '',
      '> 所有金额以系统后台实算结果为准。',
      '',
      '---',
      '',
      '```text',
      '总计: 5 条',
      '```',
      '',
      '| 会员姓名 | 职务 | 应缴金额 | 状态 |',
      '| --- | :---: | ---: | --- |',
      '| QA测验会员甲（示例） | **会员** | ¥1,000.00 | 已缴清 |',
      '| 邓启航（示例） | 理事 | ¥3,000.00 | 已逾期 |',
    ].join('\n');

    const blocks = parseSafeMarkdownBlocks(markdown);
    expect(blocks.some((b) => b.type === 'heading' && b.level === 2)).toBe(true);
    expect(blocks.some((b) => b.type === 'table')).toBe(true);

    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: markdown }));
    expect(html).toContain('<h1');
    expect(html).toContain('<h2');
    expect(html).toContain('<h3');
    expect(html).toContain('<h4');
    expect(html).toContain('<strong');
    expect(html).toContain('应收 ¥50,000.00');
    expect(html).toContain('<em');
    expect(html).toContain('<code');
    expect(html).toContain('status=OVERDUE');
    expect(html).toContain('<ul');
    expect(html).toContain('<ol');
    expect(html).toContain('<blockquote');
    expect(html).toContain('<hr');
    expect(html).toContain('<pre');
    expect(html).toContain('<table');
    expect(html).toContain('overflow-x-auto');
    expect(html).toContain('QA测验会员甲（示例）');
    expect(html).toContain('¥1,000.00');
    // 原始 Markdown 控制符不应作为散乱源码留在标题/表格中
    expect(html).not.toContain('## 应收实收汇总');
    expect(html).not.toContain('| --- |');
  });

  it('physically prevents XSS by rendering raw HTML tags and script payloads strictly as escaped plain text', () => {
    const xssPayload = [
      '测试 XSS 注入：<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '**<svg onload=alert(2)>加粗文本</svg>**',
      '| 列一 | 列二 |',
      '| --- | --- |',
      '| <iframe src="javascript:alert(3)"></iframe> | `<b>ok</b>` |',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: xssPayload }));
    // 绝不能产生未转义的 <script> / <img / <svg / <iframe 标签或任何 HTML 元素上的事件属性
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<svg\b/i);
    expect(html).not.toMatch(/<iframe\b/i);
    expect(html).not.toMatch(/<[^>]*\sonerror\s*=/i);
    expect(html).not.toMatch(/<[^>]*\sonload\s*=/i);
    // 原始文本经 React 转义后可见
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('T17 BUG-15: SafeMarkdown protects masked phone numbers (****) across inline and block syntax', () => {
  it('preserves multiple masked phone numbers on the same line without triggering cross-phone bold tags', () => {
    const markdown = '会员手机：138****9876，联系人手机：139****1111';
    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: markdown }));

    expect(html).toContain('会员手机：138****9876，联系人手机：139****1111');
    expect(html).not.toContain('<strong');
    expect(html).not.toContain('<em');
  });

  it('preserves masked phones alongside regular bold, italic, and inline code on the same line', () => {
    const markdown =
      '**联系方式**：138****9876 / *备用* 139****1111 / `136****2222`；单号后接 *备注*：135****4444 *重要*';
    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: markdown }));

    expect(html).toContain('<strong class="font-semibold text-ink">联系方式</strong>');
    expect(html).toContain('138****9876');
    expect(html).toContain('<em class="italic text-ink">备用</em>');
    expect(html).toContain('139****1111');
    expect(html).toContain('>136****2222</code>');
    expect(html).toContain('135****4444');
    expect(html).toContain('<em class="italic text-ink">重要</em>');
  });

  it('preserves masked phones wrapped directly in bold, italic, or inline code', () => {
    const markdown = '加粗 **138****9876**，斜体 *137****3333*，代码 `139****1111`';
    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: markdown }));

    expect(html).toContain('<strong class="font-semibold text-ink">138****9876</strong>');
    expect(html).toContain('<em class="italic text-ink">137****3333</em>');
    expect(html).toContain('>139****1111</code>');
  });

  it('preserves masked phones inside unordered lists, blockquotes, and GFM table cells', () => {
    const markdown = [
      '- 会员手机：138****9876，财务手机：139****1111',
      '',
      '> 优先回拨 138****9876 或 **139****1111** 核实转账信息。',
      '',
      '| 会员姓名 | 脱敏联系方式 |',
      '| --- | --- |',
      '| 贺示例（示例） | 138****9876 / 139****1111 |',
    ].join('\n');
    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: markdown }));

    expect(html).toContain('<ul');
    expect(html).toContain('会员手机：138****9876，财务手机：139****1111');
    expect(html).toContain('<blockquote');
    expect(html).toContain('优先回拨 138****9876 或 ');
    expect(html).toContain('<strong class="font-semibold text-ink">139****1111</strong>');
    expect(html).toContain('<table');
    expect(html).toContain('138****9876 / 139****1111');
  });

  it('does not collide with Private Use Area characters and keeps XSS defense intact', () => {
    const puaProbe = '\uE000\uE001\uE000MASKED4STAR\uE001\uF000';
    const markdown = `私有区探针 ${puaProbe}：138****9876 / 139****1111 <script>alert(1)</script><img src=x onerror=alert(2)>`;
    const html = renderToStaticMarkup(createElement(SafeMarkdown, { content: markdown }));

    expect(html).toContain(puaProbe);
    expect(html).toContain('138****9876 / 139****1111');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<[^>]*\sonerror\s*=/i);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
