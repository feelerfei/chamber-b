import { Fragment, type ReactNode } from 'react';
import { parseSafeMarkdownBlocks } from './safe-markdown-parser';

// 仅支持行内代码、加粗与斜体；所有内容全部以 React 文本节点渲染，自动转义任何 HTML 字符
const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*)/g;
// BUG-15: 匹配标准 11 位脱敏掩码手机号（如 138****9876），保护连续 **** 不被 Markdown 加粗/斜体误吞
const MASKED_PHONE_RE = /(?<!\d)(\d{3})\*{4}(\d{4})(?!\d)/g;

function createNonCollidingSentinel(text: string): string {
  let counter = 0;
  let sentinel = '\uE000MASKED4STAR\uE001';
  while (text.includes(sentinel)) {
    counter += 1;
    sentinel = `\uE000MASKED4STAR${counter}\uE001`;
  }
  return sentinel;
}

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  let sentinel: string | null = null;
  const protectedText = text.includes('****')
    ? text.replace(MASKED_PHONE_RE, (_match, prefix: string, suffix: string) => {
        if (sentinel === null) {
          sentinel = createNonCollidingSentinel(text);
        }
        return `${prefix}${sentinel}${suffix}`;
      })
    : text;

  const restoreMaskedStars = (value: string): string =>
    sentinel === null ? value : value.replaceAll(sentinel, '****');

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;

  for (const match of protectedText.matchAll(INLINE_TOKEN_RE)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      nodes.push(restoreMaskedStars(protectedText.slice(lastIndex, matchIndex)));
    }

    const token = match[0];
    const key = `${keyPrefix}-t-${tokenIdx}`;
    tokenIdx += 1;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-warm-paper border border-warm-border/80 px-1 py-0.5 font-mono text-[11px] text-pine"
        >
          {restoreMaskedStars(token.slice(1, -1))}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      nodes.push(
        <strong key={key} className="font-semibold text-ink">
          {restoreMaskedStars(token.slice(2, -2))}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      nodes.push(
        <em key={key} className="italic text-ink">
          {restoreMaskedStars(token.slice(1, -1))}
        </em>,
      );
    } else {
      nodes.push(restoreMaskedStars(token));
    }

    lastIndex = matchIndex + token.length;
  }

  if (lastIndex < protectedText.length) {
    nodes.push(restoreMaskedStars(protectedText.slice(lastIndex)));
  }

  return nodes;
}

function alignClass(alignment: 'left' | 'center' | 'right'): string {
  if (alignment === 'right') return 'text-right';
  if (alignment === 'center') return 'text-center';
  return 'text-left';
}

export interface SafeMarkdownProps {
  content: string;
  className?: string;
}

export function SafeMarkdown({ content, className }: SafeMarkdownProps) {
  const blocks = parseSafeMarkdownBlocks(content);

  return (
    <div
      data-testid="ai-safe-markdown"
      className={`space-y-2 text-xs text-ink leading-relaxed break-words min-w-0 ${className ?? ''}`.trim()}
    >
      {blocks.map((block, idx) => {
        const key = `md-b-${idx}`;
        switch (block.type) {
          case 'heading': {
            if (block.level === 1) {
              return (
                <h1 key={key} className="text-sm font-bold text-pine pt-1">
                  {renderInlineMarkdown(block.text, key)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2
                  key={key}
                  className="text-[13px] font-semibold text-pine border-b border-warm-border/70 pb-1 pt-1"
                >
                  {renderInlineMarkdown(block.text, key)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={key} className="text-xs font-semibold text-pine pt-0.5">
                  {renderInlineMarkdown(block.text, key)}
                </h3>
              );
            }
            return (
              <h4 key={key} className="text-xs font-semibold text-bronze pt-0.5">
                {renderInlineMarkdown(block.text, key)}
              </h4>
            );
          }

          case 'paragraph':
            return (
              <p key={key} className="leading-relaxed break-words">
                {block.lines.map((line, lIdx) => (
                  <Fragment key={`${key}-l-${lIdx}`}>
                    {lIdx > 0 ? <br /> : null}
                    {renderInlineMarkdown(line, `${key}-l-${lIdx}`)}
                  </Fragment>
                ))}
              </p>
            );

          case 'ul':
            return (
              <ul key={key} className="list-disc pl-4 space-y-1">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`} className="break-words">
                    {renderInlineMarkdown(item, `${key}-li-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={key} className="list-decimal pl-4 space-y-1">
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-li-${itemIdx}`} className="break-words">
                    {renderInlineMarkdown(item, `${key}-li-${itemIdx}`)}
                  </li>
                ))}
              </ol>
            );

          case 'blockquote':
            return (
              <blockquote
                key={key}
                className="border-l-2 border-bronze bg-warm-paper/65 rounded-r-lg px-3 py-1.5 text-ink-muted space-y-1"
              >
                {block.lines.map((line, lIdx) => (
                  <div key={`${key}-q-${lIdx}`} className="break-words">
                    {renderInlineMarkdown(line, `${key}-q-${lIdx}`)}
                  </div>
                ))}
              </blockquote>
            );

          case 'hr':
            return <hr key={key} className="border-t border-warm-border my-2" />;

          case 'code':
            return (
              <div
                key={key}
                className="overflow-x-auto rounded-lg border border-warm-border bg-warm-paper/80"
              >
                <pre className="p-2.5 text-[11px] font-mono text-ink leading-relaxed">
                  <code>{block.code}</code>
                </pre>
              </div>
            );

          case 'table':
            return (
              <div
                key={key}
                className="overflow-x-auto rounded-lg border border-warm-border bg-white max-w-full"
              >
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-warm-paper/90 border-b border-warm-border text-pine">
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={`${key}-th-${hIdx}`}
                          className={`px-2.5 py-2 font-semibold whitespace-nowrap ${alignClass(
                            block.alignments[hIdx] ?? 'left',
                          )}`}
                        >
                          {renderInlineMarkdown(header, `${key}-th-${hIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border/70">
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-tr-${rIdx}`} className="hover:bg-warm-paper/35">
                        {row.map((cell, cIdx) => (
                          <td
                            key={`${key}-td-${rIdx}-${cIdx}`}
                            className={`px-2.5 py-1.5 align-top ${alignClass(
                              block.alignments[cIdx] ?? 'left',
                            )}`}
                          >
                            {renderInlineMarkdown(cell, `${key}-td-${rIdx}-${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
