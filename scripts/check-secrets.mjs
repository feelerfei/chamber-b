#!/usr/bin/env node
/**
 * T-L4 静态密钥与敏感信息防泄露门禁扫描（AGENTS.md 红线 1 & 4）
 *
 * 扫描仓库全部文本源码、配置与文档，阻断：
 * 1. 私钥 PEM 块（RSA / EC / DSA / OPENSSH / PGP）
 * 2. 云服务商与第三方平台凭证（AWS / 阿里云 / GitHub / OpenAI / Slack）
 * 3. 非占位硬编码生产密码或高危 Secret
 * 4. 未脱敏的 11 位中国大陆手机号模式（防止真实客户手机号误入仓库）
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.vite',
  'uploads',
  'backups',
  'logs',
  'playwright-report',
  'test-results',
  '__pycache__',
]);

const IGNORED_FILES = new Set([
  'pnpm-lock.yaml',
  '.DS_Store',
]);

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.xlsx',
  '.xls',
  '.zip',
  '.gz',
  '.tar',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.mp4',
  '.mov',
  '.tsbuildinfo',
]);

// 显式允许的本地开发/测试非生产占位密码模式
const SAFE_PLACEHOLDER_RE =
  /replace_with_|example|placeholder|changeme|your_|<[^>]+>|\$\{[^}]+\}|^\s*$/i;

const RULES = [
  {
    id: 'PRIVATE_KEY_BLOCK',
    description: 'Detected private key block',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    id: 'AWS_ACCESS_KEY',
    description: 'Detected AWS access key ID',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    id: 'ALIYUN_ACCESS_KEY',
    description: 'Detected Alibaba Cloud access key ID',
    regex: /\bLTAI[A-Za-z0-9]{12,24}\b/g,
  },
  {
    id: 'GITHUB_TOKEN',
    description: 'Detected GitHub personal access token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  },
  {
    id: 'API_SECRET_TOKEN',
    description: 'Detected OpenAI/Slack-style secret token',
    regex: /\bsk-[A-Za-z0-9]{20,}\b|\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    id: 'HARDCODED_SECRET_ASSIGNMENT',
    description: 'Detected hardcoded password/secret assignment',
    regex:
      /\b(?:JWT_SECRET|SESSION_SECRET|COOKIE_SECRET|BACKUP_PASSPHRASE|OPENAI_API_KEY|DEEPSEEK_API_KEY|DASHSCOPE_API_KEY|OSS_ACCESS_KEY_SECRET|COS_SECRET_KEY)\s*[:=]\s*["']?([^"'\s#]+)["']?/g,
    filter: (match) => {
      const value = match[1] ?? '';
      return !SAFE_PLACEHOLDER_RE.test(value);
    },
  },
  {
    id: 'POSTGRES_NON_LOCAL_PASSWORD',
    description: 'Detected non-local PostgreSQL connection URI with embedded password',
    regex: /postgres(?:ql)?:\/\/([^:\s/]+):([^@\s/]+)@([^:/\s]+)/gi,
    filter: (match) => {
      const password = match[2] ?? '';
      const host = (match[3] ?? '').toLowerCase();
      const isLocalHost = host === '127.0.0.1' || host === 'localhost' || host === 'postgres';
      if (isLocalHost && SAFE_PLACEHOLDER_RE.test(password)) {
        return false;
      }
      return !SAFE_PLACEHOLDER_RE.test(password);
    },
  },
  {
    id: 'UNMASKED_CN_PHONE',
    description: 'Detected unmasked 11-digit mainland China phone number pattern',
    regex: /(?<!\d)(1[3-9]\d{9})(?!\d)/g,
    filter: (match, lineText, relPath) => {
      // 允许测试夹具中明确标注 "check-secrets:allow-synthetic-phone" 的虚构测试号
      if (lineText.includes('check-secrets:allow-synthetic-phone')) {
        return false;
      }
      // 仅对只读独立终验报告目录 reviews/ 中的仓库保留虚构演示号段 1380000xxxx 豁免
      const inReviewsDir =
        relPath.startsWith(`reviews${path.sep}`) || relPath.startsWith('reviews/');
      if (inReviewsDir && /^1380000\d{4}$/.test(match[1] ?? '')) {
        return false;
      }
      return true;
    },
  },
];

function collectFiles(dir, result = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      collectFiles(path.join(dir, entry.name), result);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }
    if (IGNORED_FILES.has(entry.name)) {
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      continue;
    }

    // 跳过自身扫描规则定义文件里的正则字面量误报
    const fullPath = path.join(dir, entry.name);
    if (path.relative(REPO_ROOT, fullPath) === path.join('scripts', 'check-secrets.mjs')) {
      continue;
    }

    // 跳过大于 2MB 的非源码大文件
    if (statSync(fullPath).size > 2 * 1024 * 1024) {
      continue;
    }

    result.push(fullPath);
  }
  return result;
}

function main() {
  const files = collectFiles(REPO_ROOT);
  const findings = [];

  for (const filePath of files) {
    const content = readFileSync(filePath, 'utf8');
    if (content.includes('\0')) {
      continue;
    }

    const lines = content.split(/\r?\n/);
    const relPath = path.relative(REPO_ROOT, filePath);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx] ?? '';
      for (const rule of RULES) {
        rule.regex.lastIndex = 0;
        let match;
        while ((match = rule.regex.exec(lineText)) !== null) {
          if (rule.filter && !rule.filter(match, lineText, relPath)) {
            continue;
          }
          findings.push({
            file: relPath,
            line: idx + 1,
            ruleId: rule.id,
            description: rule.description,
          });
        }
      }
    }
  }

  console.log(`[check:secrets] Scanned ${files.length} repository files.`);

  if (findings.length > 0) {
    console.error(`[check:secrets] FAILED: Found ${findings.length} potential secret/PII issue(s):`);
    for (const f of findings) {
      console.error(`  - ${f.file}:${f.line} [${f.ruleId}] ${f.description}`);
    }
    process.exit(1);
  }

  console.log(`[check:secrets] PASS: No secrets, private keys, or unmasked phone numbers detected.`);
}

main();
