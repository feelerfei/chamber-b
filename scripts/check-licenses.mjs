#!/usr/bin/env node
/**
 * T-L4 商业软件开源许可证分层依赖树门禁扫描（Spec 01 第二章，2026-12-08 定稿）
 *
 * 分层门禁规则：
 * 1. 生产运行时依赖（--prod，覆盖根及全部 workspace 包，零例外）：
 *    仅允许严格宽松白名单：
 *    MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD,
 *    Unlicense, CC0-1.0, BlueOak-1.0.0, PostgreSQL, Python-2.0, Zlib
 * 2. 仅开发/构建期传递依赖（devDependencies，严禁进入生产依赖树或运行时产物）：
 *    除上述白名单外，额外允许经审计的 MPL-2.0（构建工具如 lightningcss）与
 *    CC-BY-4.0（构建期静态兼容数据如 caniuse-lite），并强制校验绝未进入 prod 树且逐项输出审计明细。
 * 3. 全树严格禁止黑名单（生产 + 开发均零容忍）：
 *    AGPL, GPL, LGPL, SSPL, BUSL, Commons-Clause, NC, UNKNOWN, UNLICENSED 或未声明许可。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PNPM_STORE_DIR = path.join(REPO_ROOT, 'node_modules', '.pnpm');

const PROD_ALLOWED_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'PostgreSQL',
  'Python-2.0',
  'Zlib',
]);

// 仅限纯开发/构建期传递依赖（绝不允许进入 --prod 树）
const DEV_ONLY_ADDITIONAL_LICENSES = new Set(['MPL-2.0', 'CC-BY-4.0']);

const DEV_ALLOWED_LICENSES = new Set([
  ...PROD_ALLOWED_LICENSES,
  ...DEV_ONLY_ADDITIONAL_LICENSES,
]);

const FORBIDDEN_PATTERNS = [
  /AGPL/i,
  /(?<![A-Za-z])GPL/i,
  /LGPL/i,
  /SSPL/i,
  /BUSL/i,
  /Commons-Clause/i,
  /NonCommercial/i,
  /(?:^|[-_])NC(?:$|[-_])/i,
  /^UNLICENSED$/i,
  /^UNKNOWN$/i,
];

const NORMALIZATION_MAP = new Map([
  ['mit', 'MIT'],
  ['apache-2.0', 'Apache-2.0'],
  ['apache 2.0', 'Apache-2.0'],
  ['apache-2', 'Apache-2.0'],
  ['bsd-2-clause', 'BSD-2-Clause'],
  ['bsd-3-clause', 'BSD-3-Clause'],
  ['isc', 'ISC'],
  ['0bsd', '0BSD'],
  ['unlicense', 'Unlicense'],
  ['cc0-1.0', 'CC0-1.0'],
  ['blueoak-1.0.0', 'BlueOak-1.0.0'],
  ['postgresql', 'PostgreSQL'],
  ['python-2.0', 'Python-2.0'],
  ['zlib', 'Zlib'],
  ['mpl-2.0', 'MPL-2.0'],
  ['cc-by-4.0', 'CC-BY-4.0'],
]);

function normalizeSingleId(raw) {
  const trimmed = raw.trim().replace(/^"+|"+$/g, '');
  const mapped = NORMALIZATION_MAP.get(trimmed.toLowerCase());
  return mapped ?? trimmed;
}

function isForbiddenAtom(id) {
  return FORBIDDEN_PATTERNS.some((re) => re.test(id));
}

function tokenizeSpdx(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
      continue;
    }
    let j = i;
    while (j < expr.length && !/[\s()]/.test(expr[j])) {
      j += 1;
    }
    tokens.push(expr.slice(i, j));
    i = j;
  }
  return tokens;
}

/**
 * 递归下降解析 SPDX 表达式，支持括号、AND / OR / WITH
 */
function evaluateSpdxExpression(rawExpr, allowlist) {
  const tokens = tokenizeSpdx(rawExpr);
  if (tokens.length === 0) {
    return { allowed: false, dualChoice: false, atoms: ['UNKNOWN'] };
  }

  let pos = 0;

  function peek() {
    return tokens[pos];
  }

  function consume() {
    const t = tokens[pos];
    pos += 1;
    return t;
  }

  function parsePrimary() {
    const tok = peek();
    if (tok === '(') {
      consume();
      const inner = parseOr();
      if (peek() !== ')') {
        return { allowed: false, dualChoice: false, atoms: [rawExpr] };
      }
      consume();
      return inner;
    }

    if (!tok || tok === ')' || tok === 'AND' || tok === 'OR') {
      return { allowed: false, dualChoice: false, atoms: [rawExpr] };
    }

    const first = consume();
    let combined = first;
    if (first.toLowerCase() === 'apache' && peek() === '2.0') {
      combined = `${first} ${consume()}`;
    } else if (peek() && peek().toUpperCase() === 'WITH') {
      consume();
      const exceptionId = consume() ?? '';
      combined = `${first} WITH ${exceptionId}`;
    }

    const normalized = normalizeSingleId(combined);
    const allowed = !isForbiddenAtom(normalized) && allowlist.has(normalized);
    return { allowed, dualChoice: false, atoms: [normalized] };
  }

  function parseAnd() {
    let left = parsePrimary();
    while (peek() && peek().toUpperCase() === 'AND') {
      consume();
      const right = parsePrimary();
      left = {
        allowed: left.allowed && right.allowed,
        dualChoice: left.dualChoice || right.dualChoice,
        atoms: [...left.atoms, ...right.atoms],
      };
    }
    return left;
  }

  function parseOr() {
    let left = parseAnd();
    while (peek() && peek().toUpperCase() === 'OR') {
      consume();
      const right = parseAnd();
      const anyAllowed = left.allowed || right.allowed;
      const hadRejectedBranch = anyAllowed && (!left.allowed || !right.allowed);
      left = {
        allowed: anyAllowed,
        dualChoice: left.dualChoice || right.dualChoice || hadRejectedBranch,
        atoms: [...left.atoms, ...right.atoms],
      };
    }
    return left;
  }

  const result = parseOr();
  if (pos !== tokens.length) {
    return { allowed: false, dualChoice: false, atoms: [rawExpr] };
  }
  return result;
}

function extractLicenseExpression(pkgJson) {
  if (typeof pkgJson.license === 'string' && pkgJson.license.trim().length > 0) {
    return pkgJson.license.trim();
  }
  if (
    pkgJson.license &&
    typeof pkgJson.license === 'object' &&
    typeof pkgJson.license.type === 'string' &&
    pkgJson.license.type.trim().length > 0
  ) {
    return pkgJson.license.type.trim();
  }
  if (Array.isArray(pkgJson.licenses) && pkgJson.licenses.length > 0) {
    const parts = pkgJson.licenses
      .map((item) => (typeof item === 'string' ? item : item?.type))
      .filter((item) => typeof item === 'string' && item.trim().length > 0);
    if (parts.length > 0) {
      return parts.join(' OR ');
    }
  }
  return 'UNKNOWN';
}

function collectProductionPackagesViaPnpm() {
  const stdout = execFileSync(
    'pnpm',
    ['licenses', 'list', '--prod', '--json', '-r', '--include-workspace-root'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    },
  );

  const parsed = JSON.parse(stdout);
  const prodPackages = [];
  const prodCanonicalDirs = new Set();

  for (const [licenseKey, entries] of Object.entries(parsed)) {
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      const name = String(entry.name ?? 'unknown');
      const versions = Array.isArray(entry.versions) ? entry.versions : [];
      const paths = Array.isArray(entry.paths) ? entry.paths : [];
      const licenseExpr = String(entry.license ?? licenseKey ?? 'UNKNOWN');

      for (let idx = 0; idx < Math.max(versions.length, paths.length, 1); idx += 1) {
        const version = String(versions[idx] ?? versions[0] ?? '0.0.0');
        const pkgPath = paths[idx] ?? paths[0];
        let canonicalDir = null;
        if (typeof pkgPath === 'string' && existsSync(pkgPath)) {
          canonicalDir = realpathSync(pkgPath);
          prodCanonicalDirs.add(canonicalDir);
        }
        prodPackages.push({
          name,
          version,
          licenseExpr,
          location: canonicalDir ? path.relative(REPO_ROOT, canonicalDir) : String(pkgPath ?? ''),
          canonicalDir,
        });
      }
    }
  }

  prodPackages.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
  return { prodPackages, prodCanonicalDirs };
}

function collectAllInstalledPackages() {
  if (!existsSync(PNPM_STORE_DIR)) {
    throw new Error(`node_modules/.pnpm not found at ${PNPM_STORE_DIR}. Run pnpm install first.`);
  }

  const packages = [];
  const seenRealPaths = new Set();

  for (const storeEntry of readdirSync(PNPM_STORE_DIR, { withFileTypes: true })) {
    if (!storeEntry.isDirectory() || storeEntry.name === 'node_modules') {
      continue;
    }

    const innerNodeModules = path.join(PNPM_STORE_DIR, storeEntry.name, 'node_modules');
    if (!existsSync(innerNodeModules)) {
      continue;
    }

    for (const pkgEntry of readdirSync(innerNodeModules, { withFileTypes: true })) {
      const candidateDirs = [];
      if (pkgEntry.name.startsWith('@')) {
        const scopeDir = path.join(innerNodeModules, pkgEntry.name);
        if (lstatSync(scopeDir).isDirectory()) {
          for (const scopedEntry of readdirSync(scopeDir, { withFileTypes: true })) {
            candidateDirs.push(path.join(scopeDir, scopedEntry.name));
          }
        }
      } else {
        candidateDirs.push(path.join(innerNodeModules, pkgEntry.name));
      }

      for (const pkgDir of candidateDirs) {
        const stat = lstatSync(pkgDir);
        if (stat.isSymbolicLink()) {
          continue;
        }
        const pkgJsonPath = path.join(pkgDir, 'package.json');
        if (!existsSync(pkgJsonPath)) {
          continue;
        }
        const canonicalDir = realpathSync(pkgDir);
        if (seenRealPaths.has(canonicalDir)) {
          continue;
        }
        seenRealPaths.add(canonicalDir);

        const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
        const name = String(pkgJson.name ?? path.basename(pkgDir));
        const version = String(pkgJson.version ?? '0.0.0');
        const licenseExpr = extractLicenseExpression(pkgJson);
        packages.push({
          name,
          version,
          licenseExpr,
          location: path.relative(REPO_ROOT, pkgDir),
          canonicalDir,
        });
      }
    }
  }

  packages.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
  return packages;
}

function main() {
  // 1. 生产运行时依赖树严格核验（零例外）
  const { prodPackages, prodCanonicalDirs } = collectProductionPackagesViaPnpm();
  if (prodPackages.length === 0) {
    console.error('[check:licenses] FAILED: No production dependencies detected; refusing empty scan.');
    process.exit(1);
  }

  const prodViolations = [];
  const prodLicenseCounts = new Map();

  for (const pkg of prodPackages) {
    const evaluation = evaluateSpdxExpression(pkg.licenseExpr, PROD_ALLOWED_LICENSES);
    if (!evaluation.allowed) {
      prodViolations.push(pkg);
      continue;
    }
    prodLicenseCounts.set(pkg.licenseExpr, (prodLicenseCounts.get(pkg.licenseExpr) ?? 0) + 1);
  }

  // 2. 全量已安装依赖树（生产 + 开发/构建期传递依赖）核验
  const allPackages = collectAllInstalledPackages();
  const devViolations = [];
  const devOnlyAudited = [];
  const dualLicensedNotes = [];
  const allLicenseCounts = new Map();

  for (const pkg of allPackages) {
    const isProd = prodCanonicalDirs.has(pkg.canonicalDir);
    if (isProd) {
      const prodEval = evaluateSpdxExpression(pkg.licenseExpr, PROD_ALLOWED_LICENSES);
      if (!prodEval.allowed) {
        prodViolations.push(pkg);
        continue;
      }
      if (prodEval.dualChoice) {
        dualLicensedNotes.push({ ...pkg, scope: 'prod' });
      }
      allLicenseCounts.set(pkg.licenseExpr, (allLicenseCounts.get(pkg.licenseExpr) ?? 0) + 1);
      continue;
    }

    // 纯 devDependencies 路径
    const strictEval = evaluateSpdxExpression(pkg.licenseExpr, PROD_ALLOWED_LICENSES);
    if (strictEval.allowed) {
      if (strictEval.dualChoice) {
        dualLicensedNotes.push({ ...pkg, scope: 'dev' });
      }
      allLicenseCounts.set(pkg.licenseExpr, (allLicenseCounts.get(pkg.licenseExpr) ?? 0) + 1);
      continue;
    }

    const devEval = evaluateSpdxExpression(pkg.licenseExpr, DEV_ALLOWED_LICENSES);
    if (devEval.allowed) {
      devOnlyAudited.push(pkg);
      allLicenseCounts.set(pkg.licenseExpr, (allLicenseCounts.get(pkg.licenseExpr) ?? 0) + 1);
      continue;
    }

    devViolations.push(pkg);
  }

  console.log(
    `[check:licenses] Scanned ${prodPackages.length} production package entries and ${allPackages.length} total installed packages.`,
  );

  if (dualLicensedNotes.length > 0) {
    console.log(
      `[check:licenses] Dual-licensed packages resolved via permissive branch (${dualLicensedNotes.length}):`,
    );
    for (const pkg of dualLicensedNotes) {
      console.log(`  - [${pkg.scope}] ${pkg.name}@${pkg.version}: ${pkg.licenseExpr}`);
    }
  }

  if (devOnlyAudited.length > 0) {
    console.log(
      `[check:licenses] Audited dev-only build/data packages (verified ABSENT from production dependency tree, ${devOnlyAudited.length}):`,
    );
    for (const pkg of devOnlyAudited) {
      console.log(`  - [dev-only] ${pkg.name}@${pkg.version} | license="${pkg.licenseExpr}" | ${pkg.location}`);
    }
  }

  if (prodViolations.length > 0 || devViolations.length > 0) {
    if (prodViolations.length > 0) {
      console.error(
        `[check:licenses] FAILED (PRODUCTION): Found ${prodViolations.length} disallowed production dependency license(s):`,
      );
      for (const v of prodViolations) {
        console.error(`  - [prod] ${v.name}@${v.version} | license="${v.licenseExpr}" | ${v.location}`);
      }
    }
    if (devViolations.length > 0) {
      console.error(
        `[check:licenses] FAILED (DEV/ALL): Found ${devViolations.length} disallowed or unknown dependency license(s):`,
      );
      for (const v of devViolations) {
        console.error(`  - [dev] ${v.name}@${v.version} | license="${v.licenseExpr}" | ${v.location}`);
      }
    }
    process.exit(1);
  }

  const prodSummary = [...prodLicenseCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([lic, count]) => `${lic}(${count})`)
    .join(', ');
  const allSummary = [...allLicenseCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([lic, count]) => `${lic}(${count})`)
    .join(', ');

  console.log(`[check:licenses] PASS (prod): ${prodSummary}`);
  console.log(`[check:licenses] PASS (all ${allPackages.length} packages): ${allSummary}`);
}

main();
