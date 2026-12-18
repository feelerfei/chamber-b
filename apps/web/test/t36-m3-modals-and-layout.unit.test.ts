import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PAGES_DIR = path.resolve(__dirname, '../src/pages');

function readPageSource(fileName: string): string {
  return readFileSync(path.join(PAGES_DIR, fileName), 'utf8');
}

function extractFormOpeningTags(source: string): string[] {
  const matches = source.match(/<form\b[\s\S]*?>/g);
  return matches ?? [];
}

describe('T36 V03-01: Sponsorship & attendance candidate dropdown height cap and sticky footer', () => {
  it('ActivityDetailPage caps sponsorship/attendance candidate lists with overflow-y-auto and uses sticky footer without negative margins', () => {
    const src = readPageSource('ActivityDetailPage.tsx');

    // 赞助单位候选列表与关联会员候选列表限高可滚 + 稳定 data-testid
    expect(src).toMatch(
      /data-testid="sp-org-candidates-list"[^>]*className="[^"]*max-h-40[^"]*overflow-y-auto/,
    );
    expect(src).toMatch(
      /data-testid="sp-member-candidates-list"[^>]*className="[^"]*max-h-40[^"]*overflow-y-auto/,
    );
    // 出席弹窗会员候选列表同样限高可滚
    expect(src).toMatch(
      /data-testid="att-member-candidates-list"[^>]*className="[^"]*max-h-40[^"]*overflow-y-auto/,
    );

    // 登记本场活动赞助弹窗底部操作栏使用 sticky bottom-0 bg-warm-card 防遮挡，且不使用 -mx- 负外边距以防移动端横向溢出
    const spModalStart = src.indexOf('title="登记本场活动赞助"');
    expect(spModalStart).toBeGreaterThan(-1);
    const spModalEnd = src.indexOf('</ModalDialog>', spModalStart);
    const spModalChunk = src.slice(spModalStart, spModalEnd);

    expect(spModalChunk).toMatch(/sticky\s+bottom-0/);
    expect(spModalChunk).toContain('bg-warm-card');
    expect(spModalChunk).not.toMatch(/-mx-/);
  });

  it('ActivitiesPage applies consistent candidate list max-height and sticky footer in sponsorship modal', () => {
    const src = readPageSource('ActivitiesPage.tsx');

    expect(src).toMatch(
      /data-testid="sp-org-candidates-list"[^>]*className="[^"]*max-h-40[^"]*overflow-y-auto/,
    );
    expect(src).toMatch(
      /data-testid="sp-member-candidates-list"[^>]*className="[^"]*max-h-40[^"]*overflow-y-auto/,
    );

    const spModalStart = src.indexOf('title="登记企业赞助"');
    expect(spModalStart).toBeGreaterThan(-1);
    const spModalEnd = src.indexOf('</ModalDialog>', spModalStart);
    const spModalChunk = src.slice(spModalStart, spModalEnd);

    expect(spModalChunk).toMatch(/sticky\s+bottom-0/);
    expect(spModalChunk).toContain('bg-warm-card');
    expect(spModalChunk).not.toMatch(/-mx-/);
  });
});

describe('T36 V03-03: All 17 M3-A modal forms use noValidate and explicit Chinese role="alert" validation', () => {
  const modalFormExpectations: Array<{ file: string; expectedCount: number }> = [
    { file: 'AdminRolesPage.tsx', expectedCount: 1 },
    { file: 'ActivitiesPage.tsx', expectedCount: 5 },
    { file: 'ActivityDetailPage.tsx', expectedCount: 5 },
    { file: 'ServicesPage.tsx', expectedCount: 5 },
    { file: 'WithdrawalCandidatesPage.tsx', expectedCount: 1 },
  ];

  it('enforces noValidate on every single <form> across all 5 M3-A pages (17/17)', () => {
    let totalForms = 0;
    for (const entry of modalFormExpectations) {
      const src = readPageSource(entry.file);
      const formTags = extractFormOpeningTags(src);
      expect(formTags.length, `${entry.file} form count`).toBe(entry.expectedCount);
      totalForms += formTags.length;

      for (const tag of formTags) {
        expect(tag, `${entry.file} missing noValidate on form: ${tag}`).toMatch(/\bnoValidate\b/);
      }
    }
    expect(totalForms).toBe(17);
  });

  it('validates future dates explicitly in JS before mutating on ActivitiesPage, ActivityDetailPage, and ServicesPage', () => {
    const activitiesSrc = readPageSource('ActivitiesPage.tsx');
    expect(activitiesSrc).toContain('到账日期不能晚于今天');
    expect(activitiesSrc).toContain('请选择开始日期');
    expect(activitiesSrc).toContain('请选择发布/报送日期');

    const detailSrc = readPageSource('ActivityDetailPage.tsx');
    expect(detailSrc).toContain('到账日期不能晚于今天');
    expect(detailSrc).toContain('请填写到账日期');
    expect(detailSrc).toContain('请选择发布/报送日期');

    const servicesSrc = readPageSource('ServicesPage.tsx');
    expect(servicesSrc).toContain('来访日期不能晚于今天');
    expect(servicesSrc).toContain('请选择来访日期');
    expect(servicesSrc).toContain('请选择成果日期');
  });
});
