import { describe, expect, it } from 'vitest';
import { isSensitiveImportHeader, sanitizeExcelCellText } from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface ExcelSanitizeGoldenFile {
  schemaVersion: string;
  ruleName: string;
  formulaSanitizeCases: Array<{
    id: string;
    input: string;
    expected: string;
  }>;
  sensitiveHeaderCases: Array<{
    id: string;
    header: string;
    keywords: string[];
    expectedIgnored: boolean;
  }>;
}

const golden = loadGoldenJson<ExcelSanitizeGoldenFile>('excel-sanitize.golden.json');

describe('excel-sanitize (excel-sanitize.golden.json)', () => {
  it('contains all 10 formula sanitize cases and 6 sensitive header cases', () => {
    expect(golden.formulaSanitizeCases).toHaveLength(10);
    expect(golden.sensitiveHeaderCases).toHaveLength(6);
  });

  describe('sanitizeExcelCellText', () => {
    it.each(golden.formulaSanitizeCases)('$id: $input', ({ input, expected }) => {
      expect(sanitizeExcelCellText(input)).toBe(expected);
    });

    it('keeps space-only and space-prefixed safe text unchanged', () => {
      expect(sanitizeExcelCellText('   ')).toBe('   ');
      expect(sanitizeExcelCellText('  天津（示例）商会')).toBe('  天津（示例）商会');
    });
  });

  describe('isSensitiveImportHeader', () => {
    it.each(golden.sensitiveHeaderCases)(
      '$id: "$header" -> $expectedIgnored',
      ({ header, keywords, expectedIgnored }) => {
        expect(isSensitiveImportHeader(header, keywords)).toBe(expectedIgnored);
      },
    );

    it('uses default sensitive keywords and handles blank headers safely', () => {
      expect(isSensitiveImportHeader('联系电话')).toBe(true);
      expect(isSensitiveImportHeader('单位名称')).toBe(false);
      expect(isSensitiveImportHeader('   ')).toBe(false);
      expect(isSensitiveImportHeader('单位名称', [''])).toBe(false);
    });
  });
});
