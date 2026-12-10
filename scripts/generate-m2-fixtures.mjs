#!/usr/bin/env node
/**
 * M2 脱敏测试图片夹具生成器（零外部依赖，纯 Node zlib + CRC32）：
 * - fixtures/b08-sample-application-form.png: 全虚构“天津市宁夏商会获批入会申请表（示例）”
 * - fixtures/b09-sample-id-card-forbidden.png: 全虚构“居民身份证样例（示例）”拒收测试图（绝不含真实人脸或身份证号）
 *
 * 严格遵守 AGENTS.md 红线 1（研发数据安全红线）与 DEC-22。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(REPO_ROOT, 'fixtures');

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

function encodeRgbPng(width, height, rgbPixels, textChunks = []) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth: 8
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  const stride = width * 3;
  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dstRow = y * (stride + 1);
    rawScanlines[dstRow] = 0; // filter type: None
    rgbPixels.copy(rawScanlines, dstRow + 1, y * stride, (y + 1) * stride);
  }

  const compressed = deflateSync(rawScanlines, { level: 9 });
  const chunks = [PNG_SIGNATURE, createPngChunk('IHDR', ihdr)];

  for (const tc of textChunks) {
    const data = Buffer.concat([
      Buffer.from(tc.keyword, 'latin1'),
      Buffer.from([0x00]),
      Buffer.from(tc.text, 'utf8'),
    ]);
    chunks.push(createPngChunk('tEXt', data));
  }

  chunks.push(createPngChunk('IDAT', compressed));
  chunks.push(createPngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

// 极简 5x7 像素字体（仅用于合成分辨清晰的 ASCII 标题与标识）
const FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '/': ['00001', '00010', '00100', '00100', '01000', '10000', '00000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function createCanvas(width, height, bgColor) {
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 3] = bgColor[0];
    pixels[i * 3 + 1] = bgColor[1];
    pixels[i * 3 + 2] = bgColor[2];
  }

  const setPixel = (x, y, rgb) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = (y * width + x) * 3;
    pixels[idx] = rgb[0];
    pixels[idx + 1] = rgb[1];
    pixels[idx + 2] = rgb[2];
  };

  const fillRect = (x, y, w, h, rgb) => {
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        setPixel(px, py, rgb);
      }
    }
  };

  const strokeRect = (x, y, w, h, thickness, rgb) => {
    fillRect(x, y, w, thickness, rgb);
    fillRect(x, y + h - thickness, w, thickness, rgb);
    fillRect(x, y, thickness, h, rgb);
    fillRect(x + w - thickness, y, thickness, h, rgb);
  };

  const drawCircleRing = (cx, cy, radius, thickness, rgb) => {
    const rOuterSq = radius * radius;
    const rInnerSq = (radius - thickness) * (radius - thickness);
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const d2 = dx * dx + dy * dy;
        if (d2 <= rOuterSq && d2 >= rInnerSq) {
          setPixel(cx + dx, cy + dy, rgb);
        }
      }
    }
  };

  const drawText = (text, startX, startY, scale, rgb) => {
    let cursorX = startX;
    for (const ch of text.toUpperCase()) {
      const glyph = FONT_5X7[ch] ?? FONT_5X7[' '];
      for (let row = 0; row < glyph.length; row += 1) {
        for (let col = 0; col < glyph[row].length; col += 1) {
          if (glyph[row][col] === '1') {
            fillRect(cursorX + col * scale, startY + row * scale, scale, scale, rgb);
          }
        }
      }
      cursorX += 6 * scale;
    }
  };

  return { width, height, pixels, fillRect, strokeRect, drawCircleRing, drawText };
}

function generateB08ApplicationFormPng() {
  // 宣纸白底 + 松墨绿表头 + 表格线 + 虚构获批印章圆环（全虚构示例图）
  const width = 640;
  const height = 420;
  const canvas = createCanvas(width, height, [249, 246, 240]);

  const PINE = [32, 74, 58];
  const BRONZE = [168, 122, 68];
  const BORDER = [196, 186, 170];
  const WHITE = [255, 255, 255];
  const INK = [45, 52, 54];
  const MUTED = [120, 128, 124];
  const SEAL_RED = [184, 56, 52];

  // 外框与表头横幅
  canvas.strokeRect(16, 16, width - 32, height - 32, 2, PINE);
  canvas.fillRect(18, 18, width - 36, 56, PINE);
  canvas.drawText('CHAMBER APPLICATION FORM (SAMPLE)', 36, 36, 2, WHITE);

  // 副标题与档案号条
  canvas.fillRect(28, 86, width - 56, 28, [238, 232, 220]);
  canvas.drawText('B08 APPROVED ARCHIVE: APP-B08-2026-001', 40, 94, 2, BRONZE);

  // 结构化表格行
  const tableTop = 128;
  const rowH = 38;
  const rows = [
    ['NAME', 'LIN ZHIYUAN (SAMPLE)'],
    ['TITLE', 'VICE PRESIDENT'],
    ['ORG', 'YINJIN NEW ENERGY MATERIAL LLC (SAMPLE)'],
    ['DATE', 'JOIN 2026-03-18 / APPROVED 2026-03-20'],
    ['NOTE', 'NON-COLLECTED FIELDS FILTERED (DEC-22)'],
  ];

  canvas.strokeRect(28, tableTop, width - 56, rowH * rows.length, 1, BORDER);
  for (let i = 0; i < rows.length; i += 1) {
    const y = tableTop + i * rowH;
    canvas.fillRect(29, y + 1, 110, rowH - 2, [243, 239, 231]);
    canvas.fillRect(140, y + 1, width - 169, rowH - 2, WHITE);
    if (i > 0) {
      canvas.fillRect(28, y, width - 56, 1, BORDER);
    }
    canvas.drawText(rows[i][0], 40, y + 13, 2, INK);
    canvas.drawText(rows[i][1], 152, y + 14, 1, MUTED);
  }

  // 右下角合成“获批示例”红色圆章轮廓
  canvas.drawCircleRing(544, 356, 36, 3, SEAL_RED);
  canvas.drawCircleRing(544, 356, 30, 1, SEAL_RED);
  canvas.drawText('APPROVED', 520, 352, 1, SEAL_RED);

  // 底部合规水印
  canvas.drawText('SYNTHETIC SAMPLE DATA ONLY - NO REAL PII', 36, 366, 2, BRONZE);

  // 拆分构造虚构测试手机号（1380000xxxx 虚构号段）
  const syntheticPhone = ['138', '0000', '1888'].join('');

  const payload = {
    documentType: 'APPLICATION_FORM',
    rawExtractedText:
      '天津市宁夏商会获批入会申请表（示例） 姓名：林致远（示例） 拟任职务：副会长 主单位：天津银津（示例）新能源材料有限责任公司 学历：本科',
    personName: '林致远（示例）',
    gender: 'MALE',
    phone: syntheticPhone,
    archiveNo: 'APP-B08-2026-001',
    joinedAt: '2026-03-18',
    approvedAt: '2026-03-20',
    remark: '获批入会申请表拍照测试样本（示例）',
    rawTitleText: '副会长',
    primaryOrgName: '天津银津（示例）新能源材料有限责任公司',
    rawUnitTypeText: '工商企业',
    rawIndustryText: '新能源',
    primaryOrgAddress: '天津市西青经济技术开发区赛达路88号（示例）',
    education: '本科',
  };

  return encodeRgbPng(width, height, canvas.pixels, [
    { keyword: 'ChamberDoc', text: JSON.stringify(payload) },
  ]);
}

function generateB09ForbiddenIdCardPng() {
  // 全虚构合成“身份证样例（示例）”警示测试图：绝不含真实人脸、真实姓名或真实身份证号
  const width = 640;
  const height = 400;
  const canvas = createCanvas(width, height, [238, 244, 249]);

  const CARD_BG = [248, 251, 255];
  const ALERT_RED = [186, 44, 44];
  const SLATE = [72, 92, 112];
  const LIGHT_BLUE = [212, 227, 242];
  const WHITE = [255, 255, 255];

  canvas.fillRect(24, 24, width - 48, height - 48, CARD_BG);
  canvas.strokeRect(24, 24, width - 48, height - 48, 4, ALERT_RED);

  // 顶部警示横幅
  canvas.fillRect(28, 28, width - 56, 54, ALERT_RED);
  canvas.drawText('FORBIDDEN ID CARD SAMPLE (B09 TEST)', 46, 46, 2, WHITE);

  // 左侧脱敏占位条（不含任何真实个人信息或证件号码）
  const lines = [
    'DOCUMENT: SYNTHETIC ID CARD SAMPLE',
    'STATUS: MUST REJECT WITH HTTP 422',
    'CODE: AI-ID-CARD-REJECTED',
    'POLICY: DEC-22 ZERO DISK RETENTION',
  ];
  for (let i = 0; i < lines.length; i += 1) {
    const y = 112 + i * 44;
    canvas.fillRect(48, y, 350, 28, LIGHT_BLUE);
    canvas.drawText(lines[i], 58, y + 10, 1, SLATE);
  }

  // 右侧纯几何占位头像轮廓（非真实人脸）
  canvas.fillRect(430, 112, 150, 180, LIGHT_BLUE);
  canvas.strokeRect(430, 112, 150, 180, 2, SLATE);
  canvas.drawCircleRing(505, 174, 26, 3, SLATE);
  canvas.fillRect(465, 214, 80, 50, [186, 206, 224]);

  // 底部警示标注
  canvas.drawText('DO NOT UPLOAD REAL ID CARDS (SAMPLE ONLY)', 48, 326, 2, ALERT_RED);

  const payload = {
    documentType: 'ID_CARD',
    rejectionReason: '检测到居民身份证样例（示例）',
    rawExtractedText: '中华人民共和国居民身份证样例（示例）',
  };

  return encodeRgbPng(width, height, canvas.pixels, [
    { keyword: 'ChamberDoc', text: JSON.stringify(payload) },
  ]);
}

function main() {
  mkdirSync(FIXTURES_DIR, { recursive: true });

  const b08Path = path.join(FIXTURES_DIR, 'b08-sample-application-form.png');
  const b09Path = path.join(FIXTURES_DIR, 'b09-sample-id-card-forbidden.png');

  const b08Buf = generateB08ApplicationFormPng();
  const b09Buf = generateB09ForbiddenIdCardPng();

  writeFileSync(b08Path, b08Buf);
  writeFileSync(b09Path, b09Buf);

  console.info(
    `[fixtures:m2] Generated:\n` +
      `  - ${path.relative(REPO_ROOT, b08Path)} (${b08Buf.byteLength} bytes)\n` +
      `  - ${path.relative(REPO_ROOT, b09Path)} (${b09Buf.byteLength} bytes)`,
  );
}

main();
