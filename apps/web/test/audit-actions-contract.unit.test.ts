import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIT_ACTION_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_TARGET_TYPES,
  AUDIT_TARGET_TYPE_LABELS,
} from '@chamber/contracts';
import { describe, expect, it } from 'vitest';
import { formatAuditAction, formatAuditTargetType } from '../src/lib/format.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const API_SRC_DIR = path.resolve(__dirname, '../../api/src');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('T16 BUG-04: Audit action & target type contract completeness', () => {
  it('covers every backend audit action and targetType written across apps/api/src', () => {
    const files = collectTsFiles(API_SRC_DIR);
    const discoveredActions = new Set<string>();
    const discoveredTargetTypes = new Set<string>();

    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const m of content.matchAll(/\baction\s*:\s*'([A-Z0-9_]+)'/g)) {
        discoveredActions.add(m[1]!);
      }
      for (const m of content.matchAll(
        /\baction\s*:\s*[^,\n]*\?\s*'([A-Z0-9_]+)'\s*:\s*'([A-Z0-9_]+)'/g,
      )) {
        discoveredActions.add(m[1]!);
        discoveredActions.add(m[2]!);
      }
      for (const m of content.matchAll(
        /const\s+actionCode\s*=\s*[^;]*\?\s*'([A-Z0-9_]+)'\s*:\s*'([A-Z0-9_]+)'/g,
      )) {
        discoveredActions.add(m[1]!);
        discoveredActions.add(m[2]!);
      }
      for (const m of content.matchAll(/\btargetType\s*:\s*'([A-Z0-9_]+)'/g)) {
        discoveredTargetTypes.add(m[1]!);
      }
      if (file.endsWith('seed-acceptance.ts') && content.includes("'ACCEPTANCE_SEED_APPLIED'")) {
        discoveredActions.add('ACCEPTANCE_SEED_APPLIED');
        discoveredTargetTypes.add('SYSTEM');
      }
    }

    expect(discoveredActions.size).toBeGreaterThanOrEqual(35);
    expect(discoveredTargetTypes.size).toBeGreaterThanOrEqual(10);

    const contractActionSet = new Set<string>(AUDIT_ACTION_CODES);
    const contractTargetSet = new Set<string>(AUDIT_TARGET_TYPES);

    const missingActions = [...discoveredActions].filter((a) => !contractActionSet.has(a));
    const missingTargets = [...discoveredTargetTypes].filter((t) => !contractTargetSet.has(t));

    expect(missingActions).toEqual([]);
    expect(missingTargets).toEqual([]);

    for (const code of AUDIT_ACTION_CODES) {
      expect(AUDIT_ACTION_LABELS[code]).toBeTruthy();
      expect(formatAuditAction(code)).toBe(AUDIT_ACTION_LABELS[code]);
    }
    for (const target of AUDIT_TARGET_TYPES) {
      expect(AUDIT_TARGET_TYPE_LABELS[target]).toBeTruthy();
      expect(formatAuditTargetType(target)).toBe(AUDIT_TARGET_TYPE_LABELS[target]);
    }
  });
});
