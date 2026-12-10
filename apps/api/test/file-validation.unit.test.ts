import { API_ERROR_CODES } from '@chamber/contracts';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/security/errors.js';
import {
  buildContentDisposition,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_IMPORT_XLSX_SIZE_BYTES,
  validateApprovalAttachment,
  validateXlsxUpload,
} from '../src/security/file-validation.js';

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');

describe('file-validation unit tests (T3 magic bytes & size checks)', () => {
  it('accepts genuine JPEG, PNG, and PDF files with matching extensions', () => {
    const jpg = validateApprovalAttachment(VALID_JPEG, '入会签批（示例）.jpg');
    expect(jpg.mimeType).toBe('image/jpeg');
    expect(jpg.ext).toBe('.jpg');
    expect(jpg.safeFilename).toBe('入会签批（示例）.jpg');

    const jpeg = validateApprovalAttachment(VALID_JPEG, 'approval_demo.JPEG');
    expect(jpeg.mimeType).toBe('image/jpeg');
    expect(jpeg.ext).toBe('.jpg');

    const png = validateApprovalAttachment(VALID_PNG, '签批扫描（示例）.png');
    expect(png.mimeType).toBe('image/png');
    expect(png.ext).toBe('.png');

    const pdf = validateApprovalAttachment(VALID_PDF, '入会申请表（示例）.pdf');
    expect(pdf.mimeType).toBe('application/pdf');
    expect(pdf.ext).toBe('.pdf');
  });

  it('rejects disguised text file renamed to .jpg (magic bytes mismatch)', () => {
    const fakeJpg = Buffer.from('this is plain text disguised as jpg', 'utf8');
    expect(() => validateApprovalAttachment(fakeJpg, 'fake_approval.jpg')).toThrowError(AppError);
    try {
      validateApprovalAttachment(fakeJpg, 'fake_approval.jpg');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(400);
      expect((error as AppError).code).toBe(API_ERROR_CODES.INVALID_FILE_TYPE);
    }
  });

  it('rejects real PNG bytes uploaded with .jpg extension or unsupported extension', () => {
    expect(() => validateApprovalAttachment(VALID_PNG, 'wrong_ext.jpg')).toThrowError(AppError);
    expect(() => validateApprovalAttachment(VALID_JPEG, 'script.exe')).toThrowError(AppError);
    expect(() => validateApprovalAttachment(VALID_PDF, 'no_extension')).toThrowError(AppError);
  });

  it('rejects empty files and files exceeding 10MB', () => {
    expect(() => validateApprovalAttachment(Buffer.alloc(0), 'empty.pdf')).toThrowError(AppError);

    const oversized = Buffer.alloc(MAX_ATTACHMENT_SIZE_BYTES + 1);
    VALID_PDF.copy(oversized, 0);
    try {
      validateApprovalAttachment(oversized, 'too_large.pdf');
      expect.fail('Expected oversized file to throw FILE_TOO_LARGE');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(413);
      expect((error as AppError).code).toBe(API_ERROR_CODES.FILE_TOO_LARGE);
    }
  });

  it('builds RFC 5987 Content-Disposition header safely for Chinese and ASCII filenames', () => {
    const header = buildContentDisposition('入会签批（示例）.pdf');
    expect(header).toContain('attachment;');
    expect(header).toContain('filename="');
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain(encodeURIComponent('入会签批（示例）.pdf'));
    expect(header).not.toMatch(/[\r\n]/);

    const inlineHeader = buildContentDisposition('scan.png', 'inline');
    expect(inlineHeader).toMatch(/^inline;/);
  });
});

/**
 * 构造一个最小合法的通用 ZIP（含 hello.txt，但缺少 OOXML 的 [Content_Types].xml 与 xl/workbook.xml），
 * 用于验证普通压缩包改名为 .xlsx 会被服务端结构校验拦截。
 */
function buildGenericZipWithoutOoxml(): Buffer {
  const filename = Buffer.from('hello.txt', 'utf8');
  const content = Buffer.from('not an excel workbook', 'utf8');

  // Local file header (30 bytes + filename + content)
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
  localHeader.writeUInt16LE(20, 4); // version needed
  localHeader.writeUInt16LE(0, 6); // flags
  localHeader.writeUInt16LE(0, 8); // compression: store
  localHeader.writeUInt16LE(0, 10); // mod time
  localHeader.writeUInt16LE(0, 12); // mod date
  localHeader.writeUInt32LE(0, 14); // crc32 (not needed for entry listing)
  localHeader.writeUInt32LE(content.length, 18); // compressed size
  localHeader.writeUInt32LE(content.length, 22); // uncompressed size
  localHeader.writeUInt16LE(filename.length, 26); // filename length
  localHeader.writeUInt16LE(0, 28); // extra field length

  const cdOffset = localHeader.length + filename.length + content.length;

  // Central directory file header (46 bytes + filename)
  const cdHeader = Buffer.alloc(46);
  cdHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
  cdHeader.writeUInt16LE(20, 4); // version made by
  cdHeader.writeUInt16LE(20, 6); // version needed
  cdHeader.writeUInt16LE(0, 8); // flags
  cdHeader.writeUInt16LE(0, 10); // compression: store
  cdHeader.writeUInt16LE(0, 12); // mod time
  cdHeader.writeUInt16LE(0, 14); // mod date
  cdHeader.writeUInt32LE(0, 16); // crc32
  cdHeader.writeUInt32LE(content.length, 20); // compressed size
  cdHeader.writeUInt32LE(content.length, 24); // uncompressed size
  cdHeader.writeUInt16LE(filename.length, 28); // filename length
  cdHeader.writeUInt16LE(0, 30); // extra length
  cdHeader.writeUInt16LE(0, 32); // comment length
  cdHeader.writeUInt16LE(0, 34); // disk start
  cdHeader.writeUInt16LE(0, 36); // internal attrs
  cdHeader.writeUInt32LE(0, 38); // external attrs
  cdHeader.writeUInt32LE(0, 42); // local header offset

  const cdSize = cdHeader.length + filename.length;

  // End of central directory record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(1, 8); // entries on this disk
  eocd.writeUInt16LE(1, 10); // total entries
  eocd.writeUInt32LE(cdSize, 12); // size of central directory
  eocd.writeUInt32LE(cdOffset, 16); // offset of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([localHeader, filename, content, cdHeader, filename, eocd]);
}

describe('file-validation unit tests (T4 xlsx magic bytes & OOXML structure checks)', () => {
  it('accepts a genuine .xlsx workbook generated by ExcelJS', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('会员名单');
    ws.addRow(['序号', '姓名', '职务', '单位名称']);
    ws.addRow([1, '测试会员（示例）', '会员', '天津测试（示例）有限公司']);
    const raw = await wb.xlsx.writeBuffer();
    const buffer = Buffer.from(raw);

    const validated = validateXlsxUpload(buffer, '2026会员名单（示例）.xlsx');
    expect(validated.ext).toBe('.xlsx');
    expect(validated.safeFilename).toBe('2026会员名单（示例）.xlsx');
  });

  it('rejects a CSV file disguised with .xlsx extension (ZIP magic mismatch)', () => {
    const csvBuffer = Buffer.from('序号,姓名,职务,单位名称\n1,张三（示例）,会员,测试公司（示例）\n', 'utf8');
    try {
      validateXlsxUpload(csvBuffer, 'disguised_csv.xlsx');
      expect.fail('Expected fake csv.xlsx to throw INVALID_FILE_TYPE');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(400);
      expect((error as AppError).code).toBe(API_ERROR_CODES.INVALID_FILE_TYPE);
    }
  });

  it('rejects a generic ZIP archive renamed to .xlsx missing OOXML entries', () => {
    const zipBuffer = buildGenericZipWithoutOoxml();
    try {
      validateXlsxUpload(zipBuffer, 'plain_zip_disguised.xlsx');
      expect.fail('Expected plain zip renamed to .xlsx to throw INVALID_FILE_TYPE');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(400);
      expect((error as AppError).code).toBe(API_ERROR_CODES.INVALID_FILE_TYPE);
    }
  });

  it('rejects non-.xlsx extensions, empty buffers, and files exceeding 10MB', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1').addRow(['姓名', '单位名称']);
    const validXlsx = Buffer.from(await wb.xlsx.writeBuffer());

    expect(() => validateXlsxUpload(validXlsx, 'legacy.xls')).toThrowError(AppError);
    expect(() => validateXlsxUpload(validXlsx, 'roster.csv')).toThrowError(AppError);
    expect(() => validateXlsxUpload(Buffer.alloc(0), 'empty.xlsx')).toThrowError(AppError);

    const oversized = Buffer.alloc(MAX_IMPORT_XLSX_SIZE_BYTES + 1);
    oversized[0] = 0x50;
    oversized[1] = 0x4b;
    oversized[2] = 0x03;
    oversized[3] = 0x04;
    try {
      validateXlsxUpload(oversized, 'too_big.xlsx');
      expect.fail('Expected oversized xlsx to throw FILE_TOO_LARGE');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(413);
      expect((error as AppError).code).toBe(API_ERROR_CODES.FILE_TOO_LARGE);
    }
  });
});
