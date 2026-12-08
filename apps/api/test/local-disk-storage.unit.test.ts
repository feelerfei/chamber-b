import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';
import { StoragePathTraversalError } from '../src/storage/storage-adapter.js';

describe('LocalDiskStorage (unit)', () => {
  let rootDir: string;
  let storage: LocalDiskStorage;

  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'chamber-b-storage-unit-'));
    storage = new LocalDiskStorage(rootDir);
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('stores, checks existence, reads, and deletes objects within rootDir', async () => {
    const payload = Buffer.from('approval-file-sample-content（示例）', 'utf8');
    const meta = await storage.put('approvals/2026/sample-doc.txt', payload);

    expect(meta.storageKey).toBe('approvals/2026/sample-doc.txt');
    expect(meta.sizeBytes).toBe(payload.byteLength);
    expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await storage.exists('approvals/2026/sample-doc.txt')).toBe(true);

    const fetched = await storage.get('approvals/2026/sample-doc.txt');
    expect(fetched.equals(payload)).toBe(true);

    await storage.delete('approvals/2026/sample-doc.txt');
    expect(await storage.exists('approvals/2026/sample-doc.txt')).toBe(false);
  });

  it.each([
    '../escape.txt',
    '../../etc/passwd',
    'approvals/../../escape.txt',
    '/etc/passwd',
    '\\windows\\path.txt',
    'approvals/bad\\segment.txt',
    'approvals/./same.txt',
    'approvals/null\0byte.txt',
    '',
    '   ',
    '.',
    '..',
  ])('rejects unsafe path traversal key: %j', async (unsafeKey) => {
    await expect(storage.put(unsafeKey, Buffer.from('x'))).rejects.toThrow(
      StoragePathTraversalError,
    );
    await expect(storage.get(unsafeKey)).rejects.toThrow(StoragePathTraversalError);
    await expect(storage.exists(unsafeKey)).rejects.toThrow(StoragePathTraversalError);
    await expect(storage.delete(unsafeKey)).rejects.toThrow(StoragePathTraversalError);
  });
});
