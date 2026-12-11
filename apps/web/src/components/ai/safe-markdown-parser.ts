export type SafeMarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'paragraph'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'code'; language: string; code: string }
  | {
      type: 'table';
      headers: string[];
      alignments: Array<'left' | 'center' | 'right'>;
      rows: string[][];
    };

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const HR_RE = /^(?:\s*[-*_]\s*){3,}$/;
const UL_ITEM_RE = /^\s*[-*+]\s+(.+)$/;
const OL_ITEM_RE = /^\s*\d+\.\s+(.+)$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;
const CODE_FENCE_RE = /^\s*```([A-Za-z0-9_-]*)\s*$/;
const TABLE_SEPARATOR_CELL_RE = /^:?-{3,}:?$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseTableSeparator(line: string): Array<'left' | 'center' | 'right'> | null {
  if (!line.includes('|') || !line.includes('-')) {
    return null;
  }
  const cells = splitTableRow(line);
  if (cells.length === 0 || !cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell))) {
    return null;
  }
  return cells.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isTableStart(lines: readonly string[], index: number): boolean {
  if (index + 1 >= lines.length) {
    return false;
  }
  const headerLine = lines[index]!;
  const sepLine = lines[index + 1]!;
  if (!headerLine.includes('|')) {
    return false;
  }
  const alignments = parseTableSeparator(sepLine);
  if (!alignments) {
    return false;
  }
  const headers = splitTableRow(headerLine);
  return headers.length > 0 && headers.length === alignments.length;
}

function isBlockBoundary(lines: readonly string[], index: number): boolean {
  const line = lines[index]!;
  if (line.trim().length === 0) return true;
  if (CODE_FENCE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (UL_ITEM_RE.test(line)) return true;
  if (OL_ITEM_RE.test(line)) return true;
  if (BLOCKQUOTE_RE.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

/**
 * 零依赖安全 Markdown 块级解析器（BUG-01）：
 * 仅解析受控白名单语法并输出纯结构化节点，最终由 React JSX 文本节点渲染，
 * 严禁使用 dangerouslySetInnerHTML，从物理机制免疫任意原始 HTML / XSS 注入。
 */
export function parseSafeMarkdownBlocks(content: string): SafeMarkdownBlock[] {
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: SafeMarkdownBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    // 1. 围栏代码块
    const fenceMatch = CODE_FENCE_RE.exec(line);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !CODE_FENCE_RE.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) {
        i += 1;
      }
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // 2. 标题（# - ####）
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: headingMatch[2]!.trim() });
      i += 1;
      continue;
    }

    // 3. 分割线
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // 4. GFM 表格
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]!);
      const alignments = parseTableSeparator(lines[i + 1]!)!;
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (rowLine.trim().length === 0 || !rowLine.includes('|')) {
          break;
        }
        const cells = splitTableRow(rowLine);
        const padded = headers.map((_, idx) => cells[idx] ?? '');
        rows.push(padded);
        i += 1;
      }
      blocks.push({ type: 'table', headers, alignments, rows });
      continue;
    }

    // 5. 引用块
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const m = BLOCKQUOTE_RE.exec(lines[i]!);
        if (!m) break;
        quoteLines.push(m[1] ?? '');
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // 6. 无序列表
    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = UL_ITEM_RE.exec(lines[i]!);
        if (!m) break;
        items.push(m[1]!.trim());
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 7. 有序列表
    if (OL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = OL_ITEM_RE.exec(lines[i]!);
        if (!m) break;
        items.push(m[1]!.trim());
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 8. 普通段落（保留软换行）
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}
