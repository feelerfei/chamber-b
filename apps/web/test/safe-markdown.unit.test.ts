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
