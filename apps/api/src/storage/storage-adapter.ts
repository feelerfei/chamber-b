export interface StoredObjectMeta {
  storageKey: string;
  sizeBytes: number;
  sha256: string;
}

export interface StorageAdapter {
  put(key: string, data: Buffer): Promise<StoredObjectMeta>;
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}

export class StoragePathTraversalError extends Error {
  constructor(key: string) {
    super(`Unsafe storage key rejected: ${key}`);
    this.name = 'StoragePathTraversalError';
  }
}
