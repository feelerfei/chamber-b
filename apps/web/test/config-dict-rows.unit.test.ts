import type { DictionaryItemDto } from '@chamber/contracts';
import { describe, expect, it } from 'vitest';
import {
  appendNewDictRow,
  canRemoveDictRow,
  removeNewDictRowAt,
  toEditableDictRows,
} from '../src/pages/config-dict-rows.js';

describe('T18 BUG-17: ConfigPage dictionary draft row helpers', () => {
  const sampleItems: DictionaryItemDto[] = [
    {
      id: '11111111-1111-4111-8111-111111111101',
      dictType: 'UNIT_TYPE',
      code: 'COMPANY',
      label: '企业（示例）',
      synonyms: ['公司', '有限公司'],
      sortOrder: 10,
      isActive: true,
    },
    {
      id: '11111111-1111-4111-8111-111111111102',
      dictType: 'UNIT_TYPE',
      code: 'INSTITUTION',
      label: '事业单位（示例）',
      synonyms: ['研究院'],
      sortOrder: 20,
      isActive: false,
    },
  ];

  it('converts persisted dictionary items into editable rows with stable clientKey and non-removable flag', () => {
    const first = toEditableDictRows(sampleItems);
    const second = toEditableDictRows(sampleItems);

    expect(first).toHaveLength(2);
    expect(first[0]).toMatchObject({
      code: 'COMPANY',
      label: '企业（示例）',
      synonymsText: '公司、有限公司',
      sortOrder: 10,
      isActive: true,
    });
    expect(first[0]?.isNew).toBeFalsy();
    expect(canRemoveDictRow(first[0]!)).toBe(false);
    expect(canRemoveDictRow(first[1]!)).toBe(false);

    // 同一批持久化条目重复转换应保持确定、唯一且稳定的 clientKey
    expect(first[0]?.clientKey).toBeTruthy();
    expect(first[0]?.clientKey).toBe(second[0]?.clientKey);
    expect(first[1]?.clientKey).toBe(second[1]?.clientKey);
    expect(first[0]?.clientKey).not.toBe(first[1]?.clientKey);
  });

  it('appends a new unsaved row with isNew=true, default sortOrder, active=true, and unique clientKey', () => {
    const persisted = toEditableDictRows(sampleItems);
    const afterOne = appendNewDictRow(persisted);
    const afterTwo = appendNewDictRow(afterOne);

    expect(afterOne).toHaveLength(3);
    expect(afterOne[2]).toMatchObject({
      code: '',
      label: '',
      synonymsText: '',
      sortOrder: 30,
      isActive: true,
      isNew: true,
    });
    expect(canRemoveDictRow(afterOne[2]!)).toBe(true);

    expect(afterTwo).toHaveLength(4);
    expect(afterTwo[3]).toMatchObject({
      code: '',
      label: '',
      synonymsText: '',
      sortOrder: 40,
      isActive: true,
      isNew: true,
    });
    expect(afterTwo[2]?.clientKey).not.toBe(afterTwo[3]?.clientKey);
    expect(persisted).toHaveLength(2);
  });

  it('removes a specified unsaved new row while preserving unsaved edits on persisted rows', () => {
    const persisted = toEditableDictRows(sampleItems);
    const edited = persisted.map((row, idx) =>
      idx === 0
        ? { ...row, label: '民营企业（示例修订）', synonymsText: '公司、有限责任公司' }
        : row,
    );
    const withNewRow = appendNewDictRow(edited);

    const afterRemove = removeNewDictRowAt(withNewRow, 2);

    expect(afterRemove).toHaveLength(2);
    expect(afterRemove[0]).toMatchObject({
      clientKey: persisted[0]?.clientKey,
      code: 'COMPANY',
      label: '民营企业（示例修订）',
      synonymsText: '公司、有限责任公司',
    });
    expect(afterRemove[1]).toMatchObject({
      clientKey: persisted[1]?.clientKey,
      code: 'INSTITUTION',
      label: '事业单位（示例）',
      isActive: false,
    });
  });

  it('keeps stable clientKeys and input values aligned when removing the middle row among multiple new rows', () => {
    let rows = toEditableDictRows(sampleItems);
    rows = appendNewDictRow(rows);
    rows = appendNewDictRow(rows);
    rows = appendNewDictRow(rows);

    rows = rows.map((row, idx) => {
      if (idx === 2) return { ...row, code: 'DRAFT_A', label: '草稿甲（示例）' };
      if (idx === 3) return { ...row, code: 'DRAFT_B', label: '草稿乙（示例）' };
      if (idx === 4) return { ...row, code: 'DRAFT_C', label: '草稿丙（示例）' };
      return row;
    });

    const keyA = rows[2]!.clientKey;
    const keyB = rows[3]!.clientKey;
    const keyC = rows[4]!.clientKey;
    expect(new Set([keyA, keyB, keyC]).size).toBe(3);

    // 删除中间新增行（idx === 3，草稿乙）
    const remaining = removeNewDictRowAt(rows, 3);

    expect(remaining).toHaveLength(4);
    expect(remaining[2]).toMatchObject({
      clientKey: keyA,
      code: 'DRAFT_A',
      label: '草稿甲（示例）',
      isNew: true,
    });
    expect(remaining[3]).toMatchObject({
      clientKey: keyC,
      code: 'DRAFT_C',
      label: '草稿丙（示例）',
      isNew: true,
    });
  });

  it('defensively refuses to remove persisted rows (!row.isNew) and ignores out-of-bounds indices', () => {
    const persisted = toEditableDictRows(sampleItems);
    const withNewRow = appendNewDictRow(persisted);

    // 尝试删除已有持久化行：严禁删除，返回原数组
    const tryRemovePersisted0 = removeNewDictRowAt(withNewRow, 0);
    const tryRemovePersisted1 = removeNewDictRowAt(withNewRow, 1);
    expect(tryRemovePersisted0).toEqual(withNewRow);
    expect(tryRemovePersisted1).toEqual(withNewRow);

    // 越界索引 / 非整数索引：防御性忽略，返回原数组
    expect(removeNewDictRowAt(withNewRow, -1)).toEqual(withNewRow);
    expect(removeNewDictRowAt(withNewRow, 3)).toEqual(withNewRow);
    expect(removeNewDictRowAt(withNewRow, 99)).toEqual(withNewRow);
    expect(removeNewDictRowAt(withNewRow, 1.5)).toEqual(withNewRow);
    expect(removeNewDictRowAt(withNewRow, Number.NaN)).toEqual(withNewRow);
  });
});
