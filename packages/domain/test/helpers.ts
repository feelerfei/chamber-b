import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function loadGoldenJson<T>(filename: string): T {
  const filePath = fileURLToPath(new URL(`../../../specs/golden/${filename}`, import.meta.url));
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}
