import { describe, expect, it } from 'vitest';
import { parseMemberTitle, type ParseMemberTitleResult } from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface TitleWhitelistGoldenFile {
  schemaVersion: string;
  ruleName: string;
  cases: Array<{
    id: string;
    input: { raw: string; allowBlank: boolean };
    expected: ParseMemberTitleResult;
  }>;
}

const golden = loadGoldenJson<TitleWhitelistGoldenFile>('title-whitelist.golden.json');

describe('parseMemberTitle (title-whitelist.golden.json)', () => {
  it('contains all 14 golden test cases', () => {
    expect(golden.cases).toHaveLength(14);
  });

  it.each(golden.cases)('$id: "$input.raw" (allowBlank=$input.allowBlank)', ({ input, expected }) => {
    expect(parseMemberTitle(input.raw, input.allowBlank)).toEqual(expected);
  });

  it('defaults allowBlank to true and rejects Object.prototype property names', () => {
    expect(parseMemberTitle('  ')).toEqual({
      valid: true,
      titleCode: null,
      normalizedLabel: null,
    });
    expect(parseMemberTitle('toString')).toEqual({
      valid: false,
      titleCode: null,
      normalizedLabel: null,
    });
    expect(parseMemberTitle('constructor')).toEqual({
      valid: false,
      titleCode: null,
      normalizedLabel: null,
    });
  });
});
