import path from 'node:path';
import { API_ERROR_CODES } from '@chamber/contracts';
import { AppError } from './errors.js';

export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
export const MAX_IMPORT_XLSX_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
export const MAX_IMPORT_DATA_ROWS = 5000;

const MAX_XLSX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100MB zip-bomb protection
const MAX_XLSX_ZIP_ENTRIES = 5000;

export interface ValidatedApprovalAttachment {
  mimeType: 'image/jpeg' | 'image/png' | 'application/pdf';
  ext: '.jpg' | '.png' | '.pdf';
  safeFilename: string;
}

export interface ValidatedPhotoUpload {
  mimeType: 'image/jpeg' | 'image/png';
  ext: '.jpg' | '.png';
  safeFilename: string;
}

export interface ValidatedXlsxUpload {
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  ext: '.xlsx';
  safeFilename: string;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_SIGNATURE = 0x02014b50;
const REQUIRED_OOXML_ENTRIES = ['[content_types].xml', 'xl/workbook.xml'] as const;

function detectFileSignature(
  buffer: Buffer,
): { mimeType: ValidatedApprovalAttachment['mimeType']; ext: ValidatedApprovalAttachment['ext']; allowedExts: readonly string[] } | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg', allowedExts: ['.jpg', '.jpeg'] };
  }
  if (buffer.length >= PNG_MAGIC.length && buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    return { mimeType: 'image/png', ext: '.png', allowedExts: ['.png'] };
  }
  if (buffer.length >= PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    return { mimeType: 'application/pdf', ext: '.pdf', allowedExts: ['.pdf'] };
  }
  return null;
}

function sanitizeOriginalFilename(rawFilename: string): string {
  const base = path.basename(rawFilename.replace(/\\/g, '/'));
  // 剥离控制字符与换行，防响应头注入
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f\x7f"<>|*?:/\\]/g, '_').trim();
  return cleaned.slice(0, 200);
}

/**
 * 校验入会签批附件真实文件头魔数、扩展名一致性与大小上限（Spec 02 F2.3、DEC-11）。
 */
export function validateApprovalAttachment(
  buffer: Buffer,
  originalFilename: string,
): ValidatedApprovalAttachment {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new AppError(400, API_ERROR_CODES.INVALID_FILE_TYPE, '上传文件内容不能为空');
  }

  if (buffer.byteLength > MAX_ATTACHMENT_SIZE_BYTES) {
    throw new AppError(413, API_ERROR_CODES.FILE_TOO_LARGE, '单个签批文件大小不能超过 10MB');
  }

  const detected = detectFileSignature(buffer);
  if (!detected) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '文件格式不受支持或文件内容与扩展名不符，仅支持真实 JPG、PNG 或 PDF 文件',
    );
  }

  const safeFilename = sanitizeOriginalFilename(originalFilename);
  const extLower = path.extname(safeFilename).toLowerCase();
  if (!extLower || !detected.allowedExts.includes(extLower)) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '文件扩展名与真实文件头格式不一致，仅支持 .jpg、.jpeg、.png、.pdf',
    );
  }

  return {
    mimeType: detected.mimeType,
    ext: detected.ext,
    safeFilename,
  };
}

const MIN_PHOTO_DIMENSION_PX = 16;

function validatePngStructure(buffer: Buffer): boolean {
  // 最小 PNG：8 字节签名 + 25 字节 IHDR 块 + 12 字节 IEND 块
  if (buffer.length < 45) {
    return false;
  }
  const ihdrLen = buffer.readUInt32BE(8);
  const ihdrType = buffer.subarray(12, 16).toString('ascii');
  if (ihdrLen !== 13 || ihdrType !== 'IHDR') {
    return false;
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < MIN_PHOTO_DIMENSION_PX || height < MIN_PHOTO_DIMENSION_PX) {
    return false;
  }

  let offset = 8;
  let foundIend = false;
  while (offset + 12 <= buffer.length) {
    const chunkLen = buffer.readUInt32BE(offset);
    const chunkType = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const nextOffset = offset + 12 + chunkLen;
    if (nextOffset > buffer.length) {
      return false;
    }
    if (chunkType === 'IEND') {
      foundIend = chunkLen === 0;
      break;
    }
    offset = nextOffset;
  }
  return foundIend;
}

function validateJpegStructure(buffer: Buffer): boolean {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return false;
  }

  let offset = 2;
  let hasValidSof = false;
  let hasEoi = false;

  while (offset < buffer.length) {
    // 跳过填充字节 0xFF
    if (buffer[offset] !== 0xff) {
      return false;
    }
    while (offset < buffer.length && buffer[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buffer.length) {
      break;
    }

    const marker = buffer[offset]!;
    offset += 1;

    if (marker === 0xd9) {
      hasEoi = true;
      break;
    }
    // 无长度载荷的独立标记（TEM / RST0-RST7 / SOI）
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (offset + 2 > buffer.length) {
      return false;
    }
    const segLen = buffer.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buffer.length) {
      return false;
    }

    // SOF0 (0xC0) / SOF1 (0xC1) / SOF2 (0xC2): 读取宽高并校验最小尺寸 >= 16x16
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 7) {
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      if (width >= MIN_PHOTO_DIMENSION_PX && height >= MIN_PHOTO_DIMENSION_PX) {
        hasValidSof = true;
      }
    }

    offset += segLen;

    // 扫描数据段（SOS 0xDA）之后包含熵编码数据，检查是否以 EOI (FF D9) 完整结束
    if (marker === 0xda) {
      for (let i = buffer.length - 2; i >= offset; i -= 1) {
        if (buffer[i] === 0xff && buffer[i + 1] === 0xd9) {
          hasEoi = true;
          break;
        }
      }
      break;
    }
  }

  return hasValidSof && hasEoi;
}

/**
 * 校验 AI 拍照建档上传照片（Spec 05 §三 F10、DEC-22 & T15 m-04）：
 * 严格仅允许结构完整（PNG 含合法 IHDR >= 16x16 与 IEND；JPEG 含合法 SOF0/1/2 >= 16x16 与 EOI）的
 * 真实 JPEG / PNG 且大小 ≤ 10MB，拒绝截断/畸形图片、PDF、伪造扩展名或超大文件。
 */
export function validatePhotoUpload(
  buffer: Buffer,
  originalFilename: string,
): ValidatedPhotoUpload {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new AppError(400, API_ERROR_CODES.INVALID_FILE_TYPE, '上传图片内容不能为空');
  }

  if (buffer.byteLength > MAX_ATTACHMENT_SIZE_BYTES) {
    throw new AppError(413, API_ERROR_CODES.FILE_TOO_LARGE, '单张申请表照片大小不能超过 10MB');
  }

  const detected = detectFileSignature(buffer);
  if (!detected || (detected.mimeType !== 'image/jpeg' && detected.mimeType !== 'image/png')) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '拍照建档仅支持真实 JPG 或 PNG 格式图片，不支持 PDF 或其他文件类型',
    );
  }

  const safeFilename = sanitizeOriginalFilename(originalFilename);
  const extLower = path.extname(safeFilename).toLowerCase();
  if (!extLower || !detected.allowedExts.includes(extLower)) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '图片扩展名与真实文件头格式不一致，仅支持 .jpg、.jpeg、.png',
    );
  }

  const isStructurallyValid =
    detected.mimeType === 'image/png'
      ? validatePngStructure(buffer)
      : validateJpegStructure(buffer);
  if (!isStructurallyValid) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '上传的图片文件结构不完整、已损坏或分辨率过小（需至少 16×16 像素的完整 JPG/PNG 图片）',
    );
  }

  return {
    mimeType: detected.mimeType,
    ext: detected.ext === '.png' ? '.png' : '.jpg',
    safeFilename,
  };
}

function inspectZipCentralDirectory(buffer: Buffer): {
  entries: Set<string>;
  totalUncompressedBytes: number;
} | null {
  if (buffer.length < 22) {
    return null;
  }

  // 查找 End-of-Central-Directory (EOCD) 记录（ZIP 注释最长 65535 字节）
  const minOffset = Math.max(0, buffer.length - 22 - 65535);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE) {
      const commentLen = buffer.readUInt16LE(offset + 20);
      if (offset + 22 + commentLen === buffer.length) {
        eocdOffset = offset;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    return null;
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || totalEntries > MAX_XLSX_ZIP_ENTRIES) {
    return null;
  }
  if (cdOffset + cdSize > eocdOffset) {
    return null;
  }

  const entries = new Set<string>();
  let totalUncompressedBytes = 0;
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      return null;
    }
    if (buffer.readUInt32LE(cursor) !== ZIP_CD_SIGNATURE) {
      return null;
    }

    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const filenameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + filenameLen;
    if (nameEnd > cdOffset + cdSize) {
      return null;
    }

    const entryName = buffer
      .subarray(nameStart, nameEnd)
      .toString('utf8')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .toLowerCase();
    entries.add(entryName);

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
      return null;
    }

    cursor = nameEnd + extraLen + commentLen;
  }

  return { entries, totalUncompressedBytes };
}

/**
 * 校验会员名单导入 .xlsx 文件的扩展名、大小上限（10MB）、ZIP 魔数（50 4B 03 04）
 * 及 OOXML 核心条目（[Content_Types].xml、xl/workbook.xml），拒绝改名假 .xlsx（Spec 02 F3.1）。
 */
export function validateXlsxUpload(buffer: Buffer, originalFilename: string): ValidatedXlsxUpload {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new AppError(400, API_ERROR_CODES.INVALID_FILE_TYPE, '上传的 Excel 文件不能为空');
  }

  if (buffer.byteLength > MAX_IMPORT_XLSX_SIZE_BYTES) {
    throw new AppError(413, API_ERROR_CODES.FILE_TOO_LARGE, '导入 Excel 文件大小不能超过 10MB');
  }

  const safeFilename = sanitizeOriginalFilename(originalFilename);
  const extLower = path.extname(safeFilename).toLowerCase();
  if (extLower !== '.xlsx') {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '仅支持 .xlsx 格式的 Excel 工作簿，请另存为 .xlsx 后上传',
    );
  }

  if (buffer.length < ZIP_MAGIC.length || !buffer.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '文件内容与 .xlsx 扩展名不符，请上传真实的 Excel (.xlsx) 工作簿',
    );
  }

  const zipInfo = inspectZipCentralDirectory(buffer);
  if (!zipInfo) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      'Excel 文件结构已损坏或超出安全解压上限，无法解析',
    );
  }

  const missingCore = REQUIRED_OOXML_ENTRIES.filter((entry) => !zipInfo.entries.has(entry));
  if (missingCore.length > 0) {
    throw new AppError(
      400,
      API_ERROR_CODES.INVALID_FILE_TYPE,
      '文件不是有效的 Excel (.xlsx) 工作簿，缺少核心工作簿定义',
    );
  }

  return {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: '.xlsx',
    safeFilename,
  };
}

function encodeRfc5987ValueChars(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * 构造符合 RFC 5987 的 Content-Disposition 响应头，兼顾中文文件名与旧客户端 ASCII 降级。
 */
export function buildContentDisposition(
  filename: string,
  disposition: 'attachment' | 'inline' = 'attachment',
): string {
  const safeName = sanitizeOriginalFilename(filename) || 'attachment';
  const ext = path.extname(safeName).replace(/[^A-Za-z0-9.]/g, '');
  const asciiStem = path
    .basename(safeName, path.extname(safeName))
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const asciiFallback = `${asciiStem || 'attachment'}${ext}`;
  const encodedUtf8 = encodeRfc5987ValueChars(safeName);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}
