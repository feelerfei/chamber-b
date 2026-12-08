import { API_ERROR_CODES } from '@chamber/contracts';
import { describe, expect, it } from 'vitest';
import { AppError } from '../src/security/errors.js';
import {
  buildContentDisposition,
  MAX_ATTACHMENT_SIZE_BYTES,
  validateApprovalAttachment,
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
