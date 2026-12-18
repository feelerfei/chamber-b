import type { DictionaryItemDto } from '@chamber/contracts';

export interface EditableDictRow {
  clientKey: string;
  code: string;
  label: string;
  synonymsText: string;
  sortOrder: number;
  isActive: boolean;
  isNew?: boolean;
}

let nextNewRowSeq = 0;

function generateNewRowClientKey(): string {
  nextNewRowSeq += 1;
  return `new:${nextNewRowSeq}`;
}

export function canRemoveDictRow(row: Pick<EditableDictRow, 'isNew'>): boolean {
  return row.isNew === true;
}

export function toEditableDictRows(items: DictionaryItemDto[]): EditableDictRow[] {
  const seenKeys = new Set<string>();
  return items.map((item, idx) => {
    const baseKey = item.id
      ? `persisted:${item.id}`
      : `persisted:${item.dictType}:${item.code}`;
    const clientKey = seenKeys.has(baseKey) ? `${baseKey}:${idx}` : baseKey;
    seenKeys.add(clientKey);
    return {
      clientKey,
      code: item.code,
      label: item.label,
      synonymsText: item.synonyms.join('、'),
      sortOrder: item.sortOrder,
      isActive: item.isActive,
    };
  });
}

export function appendNewDictRow(
  rows: EditableDictRow[],
  createKey: () => string = generateNewRowClientKey,
): EditableDictRow[] {
  return [
    ...rows,
    {
      clientKey: createKey(),
      code: '',
      label: '',
      synonymsText: '',
      sortOrder: (rows.length + 1) * 10,
      isActive: true,
      isNew: true,
    },
  ];
}

export function removeNewDictRowAt(rows: EditableDictRow[], index: number): EditableDictRow[] {
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) {
    return rows;
  }
  const target = rows[index];
  if (!target || !canRemoveDictRow(target)) {
    return rows;
  }
  return rows.filter((_, i) => i !== index);
}
