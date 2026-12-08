import path from 'node:path';
import { API_ERROR_CODES } from '@chamber/contracts';
import { AppError } from './errors.js';

export const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

export interface ValidatedApprovalAttachment {
  mimeType: 'image/jpeg' | 'image/png' | 'application/pdf';
  ext: '.jpg' | '.png' | '.pdf';
  safeFilename: string;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-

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
