#!/usr/bin/env node
/**
 * 将 docs/用户使用说明书.md 导出为高质量中文 A4 排版 PDF：
 * - 零新增第三方依赖：复用 @chamber/e2e 已安装的 Playwright Chromium 渲染
 * - 视觉配色与系统 Web 端保持一致（深松绿 #1E4D3B、青铜金 #9A6B32、暖宣纸 #FAF8F4）
 * - 支持目录卡片、四步开局矢量流程图、表格表头跨页重复、安全提醒高亮盒及页眉页脚页码
 *
 * 输出：docs/天津市宁夏商会会员管理系统-用户使用说明书.pdf
 */

import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const INPUT_MD_PATH = path.join(REPO_ROOT, 'docs', '用户使用说明书.md');
const OUTPUT_PDF_PATH = path.join(
  REPO_ROOT,
  'docs',
  '天津市宁夏商会会员管理系统-用户使用说明书.pdf',
);

const requireFromE2e = createRequire(path.join(REPO_ROOT, 'e2e', 'package.json'));
const { chromium } = requireFromE2e('@playwright/test');

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// 保护掩码手机号（如 138****5678）不被 ** / * 强调语法误解析
const MASKED_PHONE_RE = /(?<!\d)(\d{3})\*{4}(\d{4})(?!\d)/g;
const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*)/g;

function renderCodeOnly(text) {
  let out = '';
  let lastIdx = 0;
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      out += escapeHtml(text.slice(lastIdx, idx));
    }
    out += `<code>${escapeHtml(match[1])}</code>`;
    lastIdx = idx + match[0].length;
  }
  if (lastIdx < text.length) {
    out += escapeHtml(text.slice(lastIdx));
  }
  return out;
}

function renderInlineHtml(rawText) {
  const sentinel = '\uE000MASK4\uE001';
  const protectedText = rawText.replace(MASKED_PHONE_RE, `$1${sentinel}$2`);

  let out = '';
  let lastIdx = 0;
  for (const match of protectedText.matchAll(INLINE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      out += escapeHtml(protectedText.slice(lastIdx, idx));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      out += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out += `<strong>${renderCodeOnly(token.slice(2, -2))}</strong>`;
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out += `<em>${renderCodeOnly(token.slice(1, -1))}</em>`;
    } else {
      out += escapeHtml(token);
    }
    lastIdx = idx + token.length;
  }
  if (lastIdx < protectedText.length) {
    out += escapeHtml(protectedText.slice(lastIdx));
  }
  return out.replaceAll(sentinel, '****');
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((c) => c.trim());
}

function parseTableSeparator(line) {
  if (!line.includes('|') || !line.includes('-')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0 || !cells.every((c) => /^:?-{3,}:?$/.test(c))) return null;
  return cells.map((c) => {
    const l = c.startsWith(':');
    const r = c.endsWith(':');
    if (l && r) return 'center';
    if (r) return 'right';
    return 'left';
  });
}

function renderOnboardingFlowSvg() {
  const steps = [
    { num: '01', title: '账号管理', desc: '给秘书长 / 财务 / 会长\n开通独立实名账号' },
    { num: '02', title: '规则配置', desc: '核对单位/行业词典\n与当年 6 档会费标准' },
    { num: '03', title: '名单导入 / 建档', desc: '导入老名单、手工建档\n或 AI 申请表拍照建档' },
    { num: '04', title: '批量生成应缴', desc: '会费台账一键生成应缴\n财务与工作台同步生效' },
  ];

  const cardsHtml = steps
    .map(
      (s, i) => `
      <div class="flow-step">
        <div class="flow-badge">第 ${s.num} 步</div>
        <div class="flow-title">${escapeHtml(s.title)}</div>
        <div class="flow-desc">${escapeHtml(s.desc).replaceAll('\n', '<br/>')}</div>
      </div>
      ${i < steps.length - 1 ? '<div class="flow-arrow" aria-hidden="true">→</div>' : ''}
    `,
    )
    .join('');

  return `<div class="flow-diagram">${cardsHtml}</div>`;
}

/**
 * 递归解析任意缩进层级的 Markdown 有序/无序列表
 */
function matchListLine(line) {
  const ulMatch = /^(\s*)[-*+]\s+(.+)$/.exec(line);
  if (ulMatch) {
    return { indent: ulMatch[1].length, ordered: false, text: ulMatch[2] };
  }
  const olMatch = /^(\s*)\d+\.\s+(.+)$/.exec(line);
  if (olMatch) {
    return { indent: olMatch[1].length, ordered: true, text: olMatch[2] };
  }
  return null;
}

function parseListBlock(lines, startIndex, baseIndent, ordered) {
  const items = [];
  let i = startIndex;

  while (i < lines.length) {
    const parsed = matchListLine(lines[i]);
    if (!parsed || parsed.indent < baseIndent) break;
    if (parsed.indent === baseIndent && parsed.ordered !== ordered) break;

    if (parsed.indent > baseIndent) {
      if (items.length === 0) break;
      const nested = parseListBlock(lines, i, parsed.indent, parsed.ordered);
      items[items.length - 1].children.push(nested.html);
      i = nested.nextIndex;
      continue;
    }

    items.push({ text: parsed.text, children: [] });
    i += 1;

    while (i < lines.length) {
      const next = matchListLine(lines[i]);
      if (!next || next.indent <= baseIndent) break;
      const nested = parseListBlock(lines, i, next.indent, next.ordered);
      items[items.length - 1].children.push(nested.html);
      i = nested.nextIndex;
    }
  }

  const tag = ordered ? 'ol' : 'ul';
  const html = `<${tag}>${items
    .map((item) => `<li>${renderInlineHtml(item.text)}${item.children.join('')}</li>`)
    .join('')}</${tag}>`;

  return { html, nextIndex: i };
}

function parseMarkdownToHtml(markdown) {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let docTitle = '天津市宁夏商会会员管理与服务系统 — 用户使用说明书';
  const metaLines = [];
  const sections = [];
  const bodyParts = [];

  let i = 0;

  // 提取顶部 H1 标题与紧跟的元数据引用块作为封面抬头
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i < lines.length && lines[i].startsWith('# ')) {
    docTitle = lines[i].slice(2).trim();
    i += 1;
  }
  while (i < lines.length && lines[i].trim() === '') i += 1;
  while (i < lines.length && lines[i].startsWith('>')) {
    metaLines.push(lines[i].replace(/^>\s?/, '').replace(/\s{2,}$/, '').trim());
    i += 1;
  }

  let sectionCounter = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // 水平分割线：节与节已有清晰顶部留白，跳过多余横线
    if (/^-{3,}$/.test(line.trim())) {
      i += 1;
      continue;
    }

    // 围栏代码块（mermaid 转为精美 4 步流程图）
    const fenceMatch = /^```([A-Za-z0-9_-]*)\s*$/.exec(line.trim());
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      if (lang === 'mermaid') {
        bodyParts.push(renderOnboardingFlowSvg());
      } else {
        bodyParts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      }
      continue;
    }

    // 二级标题
    const h2Match = /^##\s+(.+)$/.exec(line);
    if (h2Match) {
      sectionCounter += 1;
      const titleText = h2Match[1].trim();
      const id = `sec-${sectionCounter}`;
      sections.push({ id, title: titleText });
      const isTestAccountSec = titleText.includes('测试与演示环境');
      const cls = isTestAccountSec ? ' class="section-heading highlight-section"' : ' class="section-heading"';
      bodyParts.push(`<h2 id="${id}"${cls}>${renderInlineHtml(titleText)}</h2>`);
      i += 1;
      continue;
    }

    // 三级标题
    const h3Match = /^###\s+(.+)$/.exec(line);
    if (h3Match) {
      bodyParts.push(`<h3>${renderInlineHtml(h3Match[1].trim())}</h3>`);
      i += 1;
      continue;
    }

    // GFM 表格
    if (i + 1 < lines.length && line.includes('|')) {
      const alignments = parseTableSeparator(lines[i + 1]);
      if (alignments) {
        const headers = splitTableRow(line);
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          const cells = splitTableRow(lines[i]);
          rows.push(headers.map((_, idx) => cells[idx] ?? ''));
          i += 1;
        }
        const isAccountTable = headers.some((h) => h.includes('登录用户名'));
        const tableCls = isAccountTable ? ' class="account-table"' : '';
        const thead = `<thead><tr>${headers
          .map(
            (h, idx) =>
              `<th style="text-align:${alignments[idx] || 'left'}">${renderInlineHtml(h)}</th>`,
          )
          .join('')}</tr></thead>`;
        const tbody = `<tbody>${rows
          .map(
            (r) =>
              `<tr>${r
                .map(
                  (c, idx) =>
                    `<td style="text-align:${alignments[idx] || 'left'}">${renderInlineHtml(c)}</td>`,
                )
                .join('')}</tr>`,
          )
          .join('')}</tbody>`;
        bodyParts.push(`<table${tableCls}>${thead}${tbody}</table>`);
        continue;
      }
    }

    // 引用提醒块（支持内部嵌套无序列表）
    if (line.startsWith('>')) {
      const qLines = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        qLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      const rawJoined = qLines.join('\n');
      const isWarning = rawJoined.includes('安全提醒') || rawJoined.includes('必读');
      const innerParts = [];
      let qi = 0;
      while (qi < qLines.length) {
        const ql = qLines[qi].trim();
        if (!ql) {
          qi += 1;
          continue;
        }
        if (/^[-*+]\s+/.test(ql)) {
          const lis = [];
          while (qi < qLines.length && /^[-*+]\s+/.test(qLines[qi].trim())) {
            lis.push(qLines[qi].trim().replace(/^[-*+]\s+/, ''));
            qi += 1;
          }
          innerParts.push(`<ul>${lis.map((x) => `<li>${renderInlineHtml(x)}</li>`).join('')}</ul>`);
        } else {
          innerParts.push(`<p>${renderInlineHtml(ql)}</p>`);
          qi += 1;
        }
      }
      bodyParts.push(
        `<div class="callout ${isWarning ? 'callout-warn' : 'callout-info'}">${innerParts.join('')}</div>`,
      );
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(line)) {
      const parsed = parseListBlock(lines, i, 0, true);
      bodyParts.push(parsed.html);
      i = parsed.nextIndex;
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(line)) {
      const parsed = parseListBlock(lines, i, 0, false);
      bodyParts.push(parsed.html);
      i = parsed.nextIndex;
      continue;
    }

    // 普通段落
    const paraLines = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^#{2,3}\s+/.test(lines[i]) &&
      !/^-{3,}$/.test(lines[i].trim()) &&
      !lines[i].startsWith('>') &&
      !/^```/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i]) &&
      !/^[-*+]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    bodyParts.push(`<p>${paraLines.map((pl) => renderInlineHtml(pl)).join('<br/>')}</p>`);
  }

  return { docTitle, metaLines, sections, bodyHtml: bodyParts.join('\n') };
}

function buildHtmlDocument({ docTitle, metaLines, sections, bodyHtml }) {
  const tocHtml = sections
    .map(
      (s) =>
        `<a class="toc-item" href="#${s.id}"><span class="toc-dot"></span><span>${escapeHtml(s.title)}</span></a>`,
    )
    .join('');

  const metaHtml = metaLines
    .map((m) => `<div class="meta-line">${renderInlineHtml(m)}</div>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docTitle)}</title>
  <style>
    @page {
      size: A4;
      margin: 18mm 15mm 18mm 15mm;
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      padding: 0;
      font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 9.6pt;
      line-height: 1.62;
      color: #1f2937;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    /* 首页抬头横幅 */
    .masthead {
      background: linear-gradient(135deg, #163b2d 0%, #1e4d3b 65%, #275e49 100%);
      color: #ffffff;
      border-radius: 10px;
      padding: 20px 24px 18px;
      margin-bottom: 14px;
      border-bottom: 4px solid #b8863e;
    }

    .masthead-kicker {
      font-size: 8.5pt;
      letter-spacing: 0.12em;
      color: #e6cfa4;
      font-weight: 600;
      margin-bottom: 6px;
    }

    .masthead h1 {
      margin: 0 0 10px;
      font-size: 16.5pt;
      line-height: 1.3;
      font-weight: 700;
      color: #ffffff;
    }

    .masthead-meta {
      background: rgba(255, 255, 255, 0.1);
      border: 1px solid rgba(255, 255, 255, 0.18);
      border-radius: 7px;
      padding: 9px 12px;
      font-size: 8.6pt;
      line-height: 1.55;
      color: #f3f6f4;
    }

    .masthead-meta strong {
      color: #f5dfb6;
    }

    .meta-line + .meta-line {
      margin-top: 2px;
    }

    /* 快速目录卡 */
    .toc-box {
      background: #faf8f4;
      border: 1px solid #e5dfd3;
      border-radius: 8px;
      padding: 11px 14px 12px;
      margin-bottom: 16px;
      break-inside: avoid;
    }

    .toc-title {
      font-size: 9.5pt;
      font-weight: 700;
      color: #1e4d3b;
      margin-bottom: 7px;
      padding-bottom: 4px;
      border-bottom: 1px solid #e5dfd3;
    }

    .toc-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px 16px;
    }

    .toc-item {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 8.6pt;
      color: #374151;
      text-decoration: none;
      line-height: 1.45;
    }

    .toc-dot {
      width: 5px;
      height: 5px;
      border-radius: 999px;
      background: #9a6b32;
      flex-shrink: 0;
    }

    /* 章节标题 */
    h2.section-heading {
      margin: 18px 0 8px;
      padding: 6px 10px;
      font-size: 12pt;
      font-weight: 700;
      color: #1e4d3b;
      background: #f3f7f5;
      border-left: 4px solid #1e4d3b;
      border-radius: 0 6px 6px 0;
      break-after: avoid;
      page-break-after: avoid;
    }

    h2.highlight-section {
      color: #7c4f18;
      background: #fdf6ea;
      border-left-color: #b8863e;
      break-before: page;
      page-break-before: always;
      margin-top: 0;
    }

    h3 {
      margin: 12px 0 5px;
      font-size: 10.3pt;
      font-weight: 700;
      color: #244b3c;
      break-after: avoid;
      page-break-after: avoid;
    }

    p {
      margin: 5px 0 7px;
    }

    ul, ol {
      margin: 4px 0 8px;
      padding-left: 19px;
    }

    li {
      margin: 3px 0;
    }

    li > ul, li > ol {
      margin-top: 3px;
      margin-bottom: 4px;
    }

    strong {
      color: #111827;
      font-weight: 600;
    }

    code {
      font-family: "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      font-size: 8.5pt;
      background: #f4f1ea;
      color: #1e4d3b;
      border: 1px solid #e4ddd0;
      border-radius: 4px;
      padding: 0.5px 4px;
      word-break: break-all;
    }

    /* 表格样式 */
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0 12px;
      font-size: 8.5pt;
      line-height: 1.48;
      border: 1px solid #dcd5c8;
    }

    thead {
      display: table-header-group;
    }

    tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    th {
      background: #1e4d3b;
      color: #ffffff;
      font-weight: 600;
      padding: 6px 8px;
      border: 1px solid #1b4434;
      white-space: nowrap;
    }

    table.account-table th {
      background: #7c4f18;
      border-color: #6b4314;
    }

    table.account-table td:nth-child(1),
    table.account-table td:nth-child(2),
    table.account-table td:nth-child(3),
    table.account-table td:nth-child(4) {
      white-space: nowrap;
    }

    table.account-table td {
      font-size: 8.1pt;
      padding: 5.5px 6px;
    }

    table.account-table code {
      background: #fff8eb;
      border-color: #e6cca0;
      color: #7c4f18;
      font-weight: 600;
      white-space: nowrap;
      font-size: 8pt;
    }

    td {
      padding: 5.5px 8px;
      border: 1px solid #e5dfd3;
      vertical-align: top;
      word-break: break-word;
    }

    tbody tr:nth-child(even) {
      background: #faf8f4;
    }

    /* 提示框 */
    .callout {
      border-radius: 7px;
      padding: 9px 12px;
      margin: 8px 0 11px;
      font-size: 8.8pt;
      line-height: 1.55;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .callout-info {
      background: #f3f7f5;
      border: 1px solid #cde0d7;
      border-left: 3.5px solid #1e4d3b;
    }

    .callout-warn {
      background: #fef8ec;
      border: 1px solid #ebd2a2;
      border-left: 3.5px solid #b8863e;
    }

    .callout p:first-child {
      margin-top: 0;
    }

    .callout p:last-child,
    .callout ul:last-child {
      margin-bottom: 0;
    }

    /* 四步开局流程图 */
    .flow-diagram {
      display: flex;
      align-items: stretch;
      justify-content: space-between;
      gap: 6px;
      margin: 10px 0 12px;
      break-inside: avoid;
      page-break-inside: avoid;
    }

    .flow-step {
      flex: 1;
      background: #faf8f4;
      border: 1px solid #dcd5c8;
      border-top: 3px solid #1e4d3b;
      border-radius: 7px;
      padding: 8px 8px 9px;
      text-align: center;
    }

    .flow-badge {
      display: inline-block;
      background: #1e4d3b;
      color: #ffffff;
      font-size: 7.5pt;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 999px;
      margin-bottom: 5px;
    }

    .flow-title {
      font-size: 9pt;
      font-weight: 700;
      color: #1e4d3b;
      margin-bottom: 4px;
    }

    .flow-desc {
      font-size: 7.8pt;
      color: #4b5563;
      line-height: 1.42;
    }

    .flow-arrow {
      display: flex;
      align-items: center;
      font-size: 13pt;
      font-weight: 700;
      color: #9a6b32;
      flex-shrink: 0;
    }

    pre {
      background: #f6f4ef;
      border: 1px solid #e5dfd3;
      border-radius: 6px;
      padding: 8px 10px;
      font-size: 8.3pt;
      overflow-x: hidden;
      white-space: pre-wrap;
      break-inside: avoid;
    }
  </style>
</head>
<body>
  <header class="masthead">
    <div class="masthead-kicker">TIANJIN NINGXIA CHAMBER OF COMMERCE · INTERNAL USER MANUAL</div>
    <h1>${escapeHtml(docTitle)}</h1>
    <div class="masthead-meta">${metaHtml}</div>
  </header>

  <nav class="toc-box" aria-label="目录">
    <div class="toc-title">目录导航</div>
    <div class="toc-grid">${tocHtml}</div>
  </nav>

  <main>
    ${bodyHtml}
  </main>
</body>
</html>`;
}

async function main() {
  const markdown = readFileSync(INPUT_MD_PATH, 'utf8');
  const parsed = parseMarkdownToHtml(markdown);
  const html = buildHtmlDocument(parsed);

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1600 } });
    await page.setContent(html, { waitUntil: 'networkidle' });

    await page.pdf({
      path: OUTPUT_PDF_PATH,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      margin: {
        top: '18mm',
        right: '14mm',
        bottom: '18mm',
        left: '14mm',
      },
      headerTemplate: `
        <div style="width:100%;font-family:'PingFang SC','Hiragino Sans GB',sans-serif;font-size:7.5pt;color:#6b7280;padding:0 14mm;display:flex;justify-content:space-between;border-bottom:0.5px solid #e5dfd3;padding-bottom:3px;">
          <span>天津市宁夏商会会员管理与服务系统 · 用户使用说明书（v0.2.0）</span>
          <span>内部操作指引</span>
        </div>
      `,
      footerTemplate: `
        <div style="width:100%;font-family:'PingFang SC','Hiragino Sans GB',sans-serif;font-size:7.5pt;color:#6b7280;padding:0 14mm;display:flex;justify-content:space-between;border-top:0.5px solid #e5dfd3;padding-top:3px;">
          <span>安全提示：测试账号仅限演示环境，严禁录入商会真实隐私数据</span>
          <span>第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页</span>
        </div>
      `,
    });

    const stat = statSync(OUTPUT_PDF_PATH);
    console.log(
      `[export-user-manual-pdf] Generated ${path.relative(REPO_ROOT, OUTPUT_PDF_PATH)} (${(stat.size / 1024).toFixed(1)} KB)`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[export-user-manual-pdf] Failed:', err);
  process.exitCode = 1;
});
