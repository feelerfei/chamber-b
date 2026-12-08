import { createHash } from 'node:crypto';
import { access, lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type StorageAdapter,
  type StoredObjectMeta,
  StoragePathTraversalError,
} from './storage-adapter.js';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export class LocalDiskStorage implements StorageAdapter {
  private readonly resolvedRootDir: string;

  constructor(rootDir: string) {
    if (!rootDir || !rootDir.trim()) {
      throw new Error('LocalDiskStorage requires a non-empty rootDir');
    }
    this.resolvedRootDir = path.resolve(rootDir);
  }

  private resolveSafePath(key: string): string {
    if (
      typeof key !== 'string' ||
      key.length === 0 ||
      key.trim() !== key ||
      key.includes('\0') ||
      key.includes('\\') ||
      key.startsWith('/') ||
      path.isAbsolute(key)
    ) {
      throw new StoragePathTraversalError(key);
    }

    const segments = key.split('/');
    for (const seg of segments) {
      if (seg.length === 0 || seg === '.' || seg === '..' || !SAFE_SEGMENT_RE.test(seg)) {
        throw new StoragePathTraversalError(key);
      }
    }

    const resolvedTarget = path.resolve(this.resolvedRootDir, ...segments);
    const rootWithSep = this.resolvedRootDir.endsWith(path.sep)
      ? this.resolvedRootDir
      : `${this.resolvedRootDir}${path.sep}`;

    if (resolvedTarget === this.resolvedRootDir || !resolvedTarget.startsWith(rootWithSep)) {
      throw new StoragePathTraversalError(key);
    }

    return resolvedTarget;
  }

  private async assertNoSymlinkEscape(resolvedTarget: string, originalKey: string): Promise<void> {
    await mkdir(this.resolvedRootDir, { recursive: true });
    const canonicalRoot = await realpath(this.resolvedRootDir);
    const canonicalRootWithSep = canonicalRoot.endsWith(path.sep)
      ? canonicalRoot
      : `${canonicalRoot}${path.sep}`;

    // 校验已存在的最近祖先目录与目标本身不能通过符号链接跳出根目录
    let current = resolvedTarget;
    while (current !== this.resolvedRootDir && current.startsWith(`${this.resolvedRootDir}${path.sep}`)) {
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink()) {
          throw new StoragePathTraversalError(originalKey);
        }
        const canonicalCurrent = await realpath(current);
        if (
          canonicalCurrent !== canonicalRoot &&
          !canonicalCurrent.startsWith(canonicalRootWithSep)
        ) {
          throw new StoragePathTraversalError(originalKey);
        }
        break;
      } catch (err) {
        if (err instanceof StoragePathTraversalError) {
          throw err;
        }
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          current = path.dirname(current);
          continue;
        }
        throw err;
      }
    }
  }

  async put(key: string, data: Buffer): Promise<StoredObjectMeta> {
    const resolvedTarget = this.resolveSafePath(key);
    await this.assertNoSymlinkEscape(resolvedTarget, key);
    await mkdir(path.dirname(resolvedTarget), { recursive: true });
    await writeFile(resolvedTarget, data);

    const sha256 = createHash('sha256').update(data).digest('hex');
    return {
      storageKey: key,
      sizeBytes: data.byteLength,
      sha256,
    };
  }

  async get(key: string): Promise<Buffer> {
    const resolvedTarget = this.resolveSafePath(key);
    await this.assertNoSymlinkEscape(resolvedTarget, key);
    return readFile(resolvedTarget);
  }

  async exists(key: string): Promise<boolean> {
    const resolvedTarget = this.resolveSafePath(key);
    await this.assertNoSymlinkEscape(resolvedTarget, key);
    try {
      await access(resolvedTarget);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const resolvedTarget = this.resolveSafePath(key);
    await this.assertNoSymlinkEscape(resolvedTarget, key);
    try {
      await unlink(resolvedTarget);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }
  }
}
