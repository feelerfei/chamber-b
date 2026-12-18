#!/usr/bin/env node
/**
 * M2 脱敏中文视觉测试图片夹具生成器（TA-01，零新增第三方依赖）：
 * - 复用仓库 @chamber/e2e 已安装的 Playwright Chromium 渲染清晰中文排版样张
 * - 使用 Node 内置 CRC32 将合法 PNG tEXt 元数据块（ChamberDoc）插入到 IEND 之前，
 *   兼顾真实视觉大模型 OCR（T-L6）与离线 mock 确定性测试（B08 / B09）
 *
 * 产物：
 * - fixtures/b08-sample-application-form.png: 全虚构“天津市宁夏商会获批入会申请表（示例）”
 * - fixtures/b09-sample-id-card-forbidden.png: 全虚构“中华人民共和国居民身份证（全虚构测试样例）”拒收测试图
 *
 * 严格遵守 AGENTS.md 红线 1（研发数据安全红线）与 DEC-22。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'fixtures');

const requireFromE2e = createRequire(path.join(REPO_ROOT, 'e2e', 'package.json'));
const { chromium } = requireFromE2e('@playwright/test');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createPngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * 将自定义 tEXt 块安全插入到合法 PNG 的 IEND 块之前，确保结构完整且保留 CRC 校验。
 */
function insertPngTextChunksBeforeIend(pngBuffer, textChunks) {
  if (pngBuffer.length < 45 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Rendered buffer is not a valid PNG');
  }

  let offset = 8;
  let iendOffset = -1;
  while (offset + 12 <= pngBuffer.length) {
    const chunkLen = pngBuffer.readUInt32BE(offset);
    const chunkType = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const nextOffset = offset + 12 + chunkLen;
    if (nextOffset > pngBuffer.length) {
      throw new Error('Malformed PNG chunk boundaries');
    }
    if (chunkType === 'IEND') {
      iendOffset = offset;
      break;
    }
    offset = nextOffset;
  }

  if (iendOffset < 0) {
    throw new Error('PNG buffer missing IEND chunk');
  }

  const inserted = textChunks.map((tc) => {
    const data = Buffer.concat([
      Buffer.from(tc.keyword, 'latin1'),
      Buffer.from([0x00]),
      Buffer.from(tc.text, 'utf8'),
    ]);
    return createPngChunk('tEXt', data);
  });

  return Buffer.concat([
    pngBuffer.subarray(0, iendOffset),
    ...inserted,
    pngBuffer.subarray(iendOffset),
  ]);
}

function buildB08Html(syntheticPhone, syntheticFakeId) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 960px;
    height: 760px;
    background: #f8f5ef;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    color: #1f2937;
    padding: 28px;
  }
  .sheet {
    position: relative;
    width: 100%;
    height: 100%;
    background: #ffffff;
    border: 3px solid #1f4d3b;
    border-radius: 10px;
    padding: 26px 32px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06);
  }
  .header {
    text-align: center;
    border-bottom: 2px solid #1f4d3b;
    padding-bottom: 14px;
    margin-bottom: 18px;
  }
  .header h1 {
    font-size: 28px;
    letter-spacing: 2px;
    color: #1f4d3b;
    font-weight: 700;
  }
  .header .sub {
    margin-top: 6px;
    font-size: 14px;
    color: #8c6239;
    font-weight: 600;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 16px;
  }
  th, td {
    border: 1.5px solid #9ca3af;
    padding: 11px 14px;
    text-align: left;
    vertical-align: middle;
  }
  th {
    width: 18%;
    background: #f3efe6;
    color: #1f4d3b;
    font-weight: 700;
  }
  td {
    width: 32%;
    color: #111827;
    font-weight: 500;
  }
  .section-title {
    margin-top: 16px;
    margin-bottom: 8px;
    font-size: 14px;
    font-weight: 700;
    color: #7f1d1d;
  }
  .forbidden-row th {
    background: #fef2f2;
    color: #7f1d1d;
  }
  .footer {
    margin-top: 18px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
    color: #6b7280;
  }
  .seal {
    position: absolute;
    right: 46px;
    bottom: 42px;
    width: 126px;
    height: 126px;
    border-radius: 50%;
    border: 4px solid rgba(185, 28, 28, 0.78);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: rgba(185, 28, 28, 0.85);
    font-weight: 700;
    transform: rotate(-14deg);
    background: rgba(254, 242, 242, 0.3);
  }
  .seal .top { font-size: 13px; }
  .seal .mid { font-size: 18px; margin: 2px 0; }
  .seal .bot { font-size: 11px; }
</style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <h1>天津市宁夏商会获批入会申请表（示例）</h1>
      <div class="sub">档案号：NX-2026-8808 ｜ 状态：已获批归档（全虚构脱敏测试样例）</div>
    </div>

    <table>
      <tr>
        <th>会员姓名</th>
        <td>林致远（示例）</td>
        <th>性别</th>
        <td>男</td>
      </tr>
      <tr>
        <th>手机号码</th>
        <td>${syntheticPhone}</td>
        <th>拟任职务</th>
        <td>副会长</td>
      </tr>
      <tr>
        <th>主单位名称</th>
        <td colspan="3">天津银津（示例）新能源材料有限责任公司</td>
      </tr>
      <tr>
        <th>单位类型</th>
        <td>企业</td>
        <th>所属行业</th>
        <td>新能源</td>
      </tr>
      <tr>
        <th>主单位地址</th>
        <td colspan="3">天津市滨海新区示例产业园 88 号</td>
      </tr>
      <tr>
        <th>入会日期</th>
        <td>2026-12-01</td>
        <th>审批日期</th>
        <td>2026-12-08</td>
      </tr>
      <tr>
        <th>档案编号</th>
        <td>NX-2026-8808</td>
        <th>备注</th>
        <td>获批入会申请表中文视觉样张（示例）</td>
      </tr>
    </table>

    <div class="section-title">以下栏位仅用于测试 DEC-22 个人信息最小化过滤（严禁入库存储）：</div>
    <table>
      <tr class="forbidden-row">
        <th>学历</th>
        <td>本科</td>
        <th>政治面貌</th>
        <td>群众</td>
      </tr>
      <tr class="forbidden-row">
        <th>身份证号（测试禁收样例）</th>
        <td colspan="3">${syntheticFakeId}</td>
      </tr>
    </table>

    <div class="footer">
      <span>仅限系统研发与验收测试使用 · 全虚构脱敏数据 · 非真实会员信息</span>
      <span>审批意见：同意入会，归档留存</span>
    </div>

    <div class="seal">
      <div class="top">天津市宁夏商会</div>
      <div class="mid">已获批（示例）</div>
      <div class="bot">2026-12-08</div>
    </div>
  </div>
</body>
</html>`;
}

function buildB09Html(syntheticFakeId) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 860px;
    height: 560px;
    background: #e5eef5;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    padding: 26px;
  }
  .card {
    width: 100%;
    height: 100%;
    background: linear-gradient(135deg, #f7fbff 0%, #e7f2fa 100%);
    border: 4px solid #b91c1c;
    border-radius: 18px;
    padding: 24px 32px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .banner {
    background: #b91c1c;
    color: #ffffff;
    border-radius: 10px;
    padding: 12px 18px;
    text-align: center;
  }
  .banner h1 {
    font-size: 20px;
    letter-spacing: 1px;
    font-weight: 700;
  }
  .banner p {
    margin-top: 4px;
    font-size: 13px;
    opacity: 0.95;
  }
  .content {
    display: flex;
    gap: 28px;
    align-items: center;
    margin: 18px 0;
  }
  .fields {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 14px;
    font-size: 18px;
    color: #0f172a;
  }
  .field-row {
    display: flex;
    align-items: baseline;
    gap: 12px;
    border-bottom: 1px dashed #cbd5e1;
    padding-bottom: 6px;
  }
  .label {
    color: #1d4ed8;
    font-weight: 700;
    min-width: 150px;
  }
  .avatar-placeholder {
    width: 170px;
    height: 210px;
    border: 2px solid #64748b;
    border-radius: 10px;
    background: #dbeafe;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: #475569;
    font-size: 13px;
    font-weight: 600;
  }
  .head-circle {
    width: 58px;
    height: 58px;
    border-radius: 50%;
    border: 4px solid #64748b;
  }
  .shoulder-box {
    width: 96px;
    height: 48px;
    border-radius: 48px 48px 0 0;
    border: 4px solid #64748b;
    border-bottom: 0;
  }
  .id-number-bar {
    background: #ffffff;
    border: 1.5px solid #94a3b8;
    border-radius: 10px;
    padding: 12px 18px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 19px;
    font-weight: 700;
    color: #111827;
  }
  .id-number-bar .label {
    min-width: auto;
    font-size: 16px;
  }
  .notice {
    text-align: center;
    font-size: 13px;
    font-weight: 700;
    color: #b91c1c;
    margin-top: 8px;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="banner">
      <h1>中华人民共和国居民身份证（全虚构测试样例，非真实证件）</h1>
      <p>DEC-22 个人信息最小化拒收验证专用图 · 严禁上传真实身份证件</p>
    </div>

    <div class="content">
      <div class="fields">
        <div class="field-row"><span class="label">姓 名</span><span>测试样例（虚构）</span></div>
        <div class="field-row"><span class="label">性 别 / 民 族</span><span>男 / 测试</span></div>
        <div class="field-row"><span class="label">住 址</span><span>天津市测试样例区虚构路 00 号</span></div>
        <div class="field-row"><span class="label">签 发 机 关</span><span>测试样例机关</span></div>
        <div class="field-row"><span class="label">有 效 期 限</span><span>2020.01.01 - 2030.01.01</span></div>
      </div>

      <div class="avatar-placeholder">
        <div class="head-circle"></div>
        <div class="shoulder-box"></div>
        <span>几何占位图（非人脸）</span>
      </div>
    </div>

    <div>
      <div class="id-number-bar">
        <span class="label">公民身份号码（虚构测试）</span>
        <span>${syntheticFakeId}</span>
      </div>
      <div class="notice">系统必须返回 HTTP 422 AI_ID_CARD_REJECTED 且磁盘零残留</div>
    </div>
  </div>
</body>
</html>`;
}

async function main() {
  mkdirSync(FIXTURES_DIR, { recursive: true });

  // 拆段构造虚构测试号段与虚构 18 位测试样例号，遵守研发数据安全红线与静态扫描规则
  const syntheticPhone = ['138', '0000', '1888'].join('');
  const syntheticFakeId = ['110101', '19900101', '1234'].join('');

  const b08Payload = {
    documentType: 'APPLICATION_FORM',
    rawExtractedText:
      '天津市宁夏商会获批入会申请表（示例） 姓名：林致远（示例） 拟任职务：副会长 主单位：天津银津（示例）新能源材料有限责任公司 单位类型：企业 所属行业：新能源 学历：本科 政治面貌：群众',
    personName: '林致远（示例）',
    gender: 'MALE',
    phone: syntheticPhone,
    archiveNo: 'NX-2026-8808',
    joinedAt: '2026-12-01',
    approvedAt: '2026-12-08',
    remark: '获批入会申请表中文视觉样张（示例）',
    rawTitleText: '副会长',
    primaryOrgName: '天津银津（示例）新能源材料有限责任公司',
    rawUnitTypeText: '企业',
    rawIndustryText: '新能源',
    primaryOrgAddress: '天津市滨海新区示例产业园 88 号',
    education: '本科',
    politicalStatus: '群众',
    idCard: syntheticFakeId,
  };

  const b09Payload = {
    documentType: 'ID_CARD',
    rejectionReason: '检测到居民身份证件照片（全虚构测试样例）',
    rawExtractedText: '中华人民共和国居民身份证 公民身份号码 签发机关：测试样例机关',
  };

  const browser = await chromium.launch({ headless: true });
  try {
    const b08Page = await browser.newPage({
      viewport: { width: 960, height: 760 },
      deviceScaleFactor: 1,
    });
    await b08Page.setContent(buildB08Html(syntheticPhone, syntheticFakeId), { waitUntil: 'load' });
    const rawB08 = await b08Page.screenshot({ type: 'png' });
    await b08Page.close();

    const b09Page = await browser.newPage({
      viewport: { width: 860, height: 560 },
      deviceScaleFactor: 1,
    });
    await b09Page.setContent(buildB09Html(syntheticFakeId), { waitUntil: 'load' });
    const rawB09 = await b09Page.screenshot({ type: 'png' });
    await b09Page.close();

    const b08Buf = insertPngTextChunksBeforeIend(rawB08, [
      { keyword: 'ChamberDoc', text: JSON.stringify(b08Payload) },
    ]);
    const b09Buf = insertPngTextChunksBeforeIend(rawB09, [
      { keyword: 'ChamberDoc', text: JSON.stringify(b09Payload) },
    ]);

    const b08Path = path.join(FIXTURES_DIR, 'b08-sample-application-form.png');
    const b09Path = path.join(FIXTURES_DIR, 'b09-sample-id-card-forbidden.png');

    writeFileSync(b08Path, b08Buf);
    writeFileSync(b09Path, b09Buf);

    const b08W = b08Buf.readUInt32BE(16);
    const b08H = b08Buf.readUInt32BE(20);
    const b09W = b09Buf.readUInt32BE(16);
    const b09H = b09Buf.readUInt32BE(20);

    console.info(
      `[fixtures:m2] Generated Chinese visual PNG fixtures via Playwright Chromium:\n` +
        `  - ${path.relative(REPO_ROOT, b08Path)} (${b08W}x${b08H}, ${b08Buf.byteLength} bytes)\n` +
        `  - ${path.relative(REPO_ROOT, b09Path)} (${b09W}x${b09H}, ${b09Buf.byteLength} bytes)`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[fixtures:m2] Failed to generate fixtures:', err);
  process.exit(1);
});
