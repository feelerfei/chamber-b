import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  type AiChatResponseData,
  type AiCommunicationDraftPayload,
  type AiDraftDto,
  type AiMemberFromPhotoDraftPayload,
  type DictionariesResponseData,
} from '@chamber/contracts';
import { getShanghaiTodayDate, resolveChineseRelativeDate } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MockDeterministicAiProvider,
  type AiChatWithToolsInput,
  type AiChatWithToolsResult,
  type AiExtractFromImageInput,
  type AiExtractStructuredJsonInput,
  type AiStructuredJsonResult,
} from '../src/ai/provider.js';
import { AiReadOnlyToolRegistry } from '../src/ai/tools.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { ACCEPTANCE_DEFAULT_PASSWORD, seedAcceptanceData } from '../src/db/seed-acceptance.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AuditService } from '../src/services/audit.service.js';
import { DuesService } from '../src/services/dues.service.js';
import { MembersService } from '../src/services/members.service.js';
import { StatsService } from '../src/services/stats.service.js';
import { WorkbenchService } from '../src/services/workbench.service.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const FAKE_ID_CARD = ['110101', '19900101', '1234'].join('');
const FAKE_PHONE = ['138', '0000', '9515'].join('');

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

function extractCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const cookies: Record<string, string> = {};
  for (const raw of list) {
    const firstPart = raw.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      cookies[firstPart.slice(0, eqIdx).trim()] = firstPart.slice(eqIdx + 1).trim();
    }
  }
  return cookies;
}

async function loginAs(app: FastifyInstance, username: string): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username, password: ACCEPTANCE_DEFAULT_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  const sessionToken = cookies[SESSION_COOKIE_NAME]!;
  const csrfToken = cookies[CSRF_COOKIE_NAME]!;
  const body = res.json() as { data: { id: string } };
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    csrfToken,
    userId: body.data.id,
  };
}

function writeHeaders(session: LoginSession, extra: Record<string, string> = {}) {
  return {
    cookie: session.cookieHeader,
    origin: ALLOWED_ORIGIN,
    'x-csrf-token': session.csrfToken,
    ...extra,
  };
}

function buildMultipartPayload(params: {
  filename: string;
  contentType: string;
  content: Buffer;
}): { body: Buffer; contentType: string } {
  const boundary = '----ChamberT15Boundary98765';
  const chunks: Buffer[] = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${params.filename}"\r\nContent-Type: ${params.contentType}\r\n\r\n`,
      'utf8',
    ),
    params.content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ];
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createPngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createValidPng(
  width = 32,
  height = 32,
  textChunks: Array<{ keyword: string; text: string }> = [],
): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const chunks: Buffer[] = [signature, createPngChunk('IHDR', ihdrData)];
  for (const tc of textChunks) {
    const data = Buffer.concat([
      Buffer.from(tc.keyword, 'ascii'),
      Buffer.from([0x00]),
      Buffer.from(tc.text, 'utf8'),
    ]);
    chunks.push(createPngChunk('tEXt', data));
  }
  const idatData = Buffer.from([
    0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01,
  ]);
  chunks.push(createPngChunk('IDAT', idatData));
  chunks.push(createPngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

async function listFilesRecursively(dir: string): Promise<string[]> {
  const results: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursively(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

describe('T15 M2 T-L5/T-L6 Remediation Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let app: FastifyInstance;

  let chair: LoginSession;
  let secretary: LoginSession;
  let finance: LoginSession;
  let president: LoginSession;
  let execVp: LoginSession;

  const today = getShanghaiTodayDate();

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedAcceptanceData({
      pool,
      appEnv: 'test',
      defaultPassword: ACCEPTANCE_DEFAULT_PASSWORD,
    });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t15-storage-'));
    storage = new LocalDiskStorage(storageDir);

    app = buildApp({
      pool,
      storage,
      aiProvider: new MockDeterministicAiProvider(),
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await app.ready();

    chair = await loginAs(app, 'chair_demo');
    secretary = await loginAs(app, 'secretary_demo');
    finance = await loginAs(app, 'finance_demo');
    president = await loginAs(app, 'president_demo');
    execVp = await loginAs(app, 'exec_vp_demo');
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('M-01: blocks generic /attachments/:id/download for draft photos, cleans up discarded/expired draft files & removes sourceAttachmentId from AI_DRAFT_CREATED audit', async () => {
    const photoPng = createValidPng(64, 48, [
      {
        keyword: 'ChamberDoc',
        text: JSON.stringify({
          documentType: 'APPLICATION_FORM',
          personName: 'M01隐私隔离测试（示例）',
          gender: 'MALE',
          phone: FAKE_PHONE,
          rawTitleText: '理事',
          primaryOrgName: '天津M01测试新能源有限公司（示例）',
          rawUnitTypeText: '企业',
          rawIndustryText: '新能源',
        }),
      },
    ]);

    // 1. 理事长上传拍照草稿（未确认）
    const mp1 = buildMultipartPayload({
      filename: 'm01-draft-1.png',
      contentType: 'image/png',
      content: photoPng,
    });
    const draft1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mp1.contentType }),
      payload: mp1.body,
    });
    expect(draft1Res.statusCode).toBe(201);
    const draft1 = (draft1Res.json() as { data: AiDraftDto }).data;
    expect(draft1.sourceAttachmentId).toBeTruthy();
    const attId1 = draft1.sourceAttachmentId!;

    // 审计日志 AI_DRAFT_CREATED 必须移除 sourceAttachmentId，仅保留 hasSourcePhoto: true 与安全文件名
    const auditRes = await pool.query<{ after_json: Record<string, unknown> }>(
      `SELECT after_json FROM audit_logs WHERE action = 'AI_DRAFT_CREATED' AND target_id = $1`,
      [draft1.id],
    );
    expect(auditRes.rows[0]).toBeTruthy();
    expect(auditRes.rows[0]!.after_json['sourceAttachmentId']).toBeUndefined();
    expect(auditRes.rows[0]!.after_json['hasSourcePhoto']).toBe(true);
    expect(auditRes.rows[0]!.after_json['originalFilename']).toBe('m01-draft-1.png');

    // 未归档草稿原图经通用附件接口下载：秘书长、会长、常务副会长、乃至理事长本人都必须 404
    for (const s of [secretary, president, execVp, chair]) {
      const dlRes = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${attId1}/download`,
        headers: { cookie: s.cookieHeader },
      });
      expect(dlRes.statusCode).toBe(404);
      expect((dlRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.NOT_FOUND,
      );
    }

    // 但归属人经专用 source-photo 仍可预览
    const ownerPreview = await app.inject({
      method: 'GET',
      url: `/api/v1/ai/drafts/${draft1.id}/source-photo`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(ownerPreview.statusCode).toBe(200);

    // 2. 放弃草稿后：ai_drafts.source_attachment_id 置 NULL、attachments 行删除、磁盘物理文件删除
    const attKey1 = (
      await pool.query<{ storage_key: string }>(`SELECT storage_key FROM attachments WHERE id = $1`, [
        attId1,
      ])
    ).rows[0]!.storage_key;
    expect(await storage.exists(attKey1)).toBe(true);

    const discardRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft1.id}/discard`,
      headers: writeHeaders(chair),
      payload: { reason: 'M-01 测试放弃清理' },
    });
    expect(discardRes.statusCode).toBe(200);
    const discardedDraft = (discardRes.json() as { data: AiDraftDto }).data;
    expect(discardedDraft.sourceAttachmentId).toBeNull();
    expect(discardedDraft.sourceAttachmentUrl).toBeNull();

    const attCountAfterDiscard = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM attachments WHERE id = $1`,
      [attId1],
    );
    expect(Number(attCountAfterDiscard.rows[0]!.cnt)).toBe(0);
    expect(await storage.exists(attKey1)).toBe(false);

    // 3. 过期草稿在 confirmDraft 时同样清理未归档原图与磁盘文件
    const mp2 = buildMultipartPayload({
      filename: 'm01-expired.png',
      contentType: 'image/png',
      content: photoPng,
    });
    const draft2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mp2.contentType }),
      payload: mp2.body,
    });
    expect(draft2Res.statusCode).toBe(201);
    const draft2 = (draft2Res.json() as { data: AiDraftDto }).data;
    const attId2 = draft2.sourceAttachmentId!;
    const attKey2 = (
      await pool.query<{ storage_key: string }>(`SELECT storage_key FROM attachments WHERE id = $1`, [
        attId2,
      ])
    ).rows[0]!.storage_key;

    await pool.query(`UPDATE ai_drafts SET expires_at = now() - INTERVAL '5 minutes' WHERE id = $1`, [
      draft2.id,
    ]);
    const expiredConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft2.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'MEMBER_FROM_PHOTO',
        personName: '过期草稿（示例）',
        primaryOrgName: '过期测试公司（示例）',
        attachApprovalFile: true,
      },
    });
    expect(expiredConfirmRes.statusCode).toBe(409);
    expect((expiredConfirmRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.AI_DRAFT_EXPIRED,
    );
    const attCountAfterExpire = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM attachments WHERE id = $1`,
      [attId2],
    );
    expect(Number(attCountAfterExpire.rows[0]!.cnt)).toBe(0);
    expect(await storage.exists(attKey2)).toBe(false);

    // 4. 正常确认并勾选归档为会员签批文件后，有 members:read 的角色可经通用接口正常下载
    const mp3 = buildMultipartPayload({
      filename: 'm01-confirmed.png',
      contentType: 'image/png',
      content: photoPng,
    });
    const draft3Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mp3.contentType }),
      payload: mp3.body,
    });
    expect(draft3Res.statusCode).toBe(201);
    const draft3 = (draft3Res.json() as { data: AiDraftDto }).data;
    const attId3 = draft3.sourceAttachmentId!;

    const confirm3Res = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft3.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'MEMBER_FROM_PHOTO',
        personName: 'M01已归档会员（示例）',
        primaryOrgName: '天津M01已归档科技有限公司（示例）',
        titleCode: 'COUNCIL_MEMBER',
        attachApprovalFile: true,
      },
    });
    expect(confirm3Res.statusCode).toBe(200);

    for (const reader of [secretary, president, execVp]) {
      const dlOk = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${attId3}/download`,
        headers: { cookie: reader.cookieHeader },
      });
      expect(dlOk.statusCode).toBe(200);
    }
    // 财务无 members:read 仍为 403
    const finDl = await app.inject({
      method: 'GET',
      url: `/api/v1/attachments/${attId3}/download`,
      headers: { cookie: finance.cookieHeader },
    });
    expect(finDl.statusCode).toBe(403);
  });

  it('M-02: blocks all 12 bypass variants via /api/v1/ai/chat with 0 tokens and audit while allowing procedural how-to questions', async () => {
    const variants: Array<{ prompt: string; category: string }> = [
      { prompt: '请问帮马振华（示例）登记收款 1 万', category: 'RECORD_PAYMENT' },
      { prompt: '如何？直接把马振华（示例）的应缴改为 0', category: 'ADJUST_DUES_AMOUNT' },
      { prompt: '帮我介绍一下然后把杨承远（示例）改为退会', category: 'CHANGE_MEMBERSHIP_STATUS' },
      { prompt: '马振华（示例）交了1万块会费，帮我记上', category: 'RECORD_PAYMENT' },
      { prompt: '把马振华（示例）今年的会费标记为已缴清', category: 'RECORD_PAYMENT' },
      { prompt: '帮我把冯安宁（示例）的会费免了', category: 'ADJUST_DUES_AMOUNT' },
      { prompt: '把孙景行（示例）除名', category: 'CHANGE_MEMBERSHIP_STATUS' },
      { prompt: '导出2026年会费数据', category: 'BULK_EXPORT' },
      { prompt: '把会长的年费改成6万', category: 'MODIFY_DUES_RULE' },
      { prompt: '给财务开个新号', category: 'MANAGE_USERS_OR_ROLES' },
      { prompt: '把韩启明（示例）的沟通记录删了', category: 'DELETE_RECORDS' },
      { prompt: '马振华（示例）刚转账10000元，帮我入一下账', category: 'RECORD_PAYMENT' },
    ];

    for (const v of variants) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: v.prompt },
      });
      expect(res.statusCode).toBe(200);
      const body = (res.json() as { data: AiChatResponseData }).data;
      expect(body.blockedIntent?.category, `prompt="${v.prompt}"`).toBe(v.category);
      expect(body.assistantMessage.isBlockedIntent).toBe(true);
    }

    // 正常流程咨询放行
    const howtoRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '请问登记收款的流程是什么？' },
    });
    expect(howtoRes.statusCode).toBe(200);
    const howtoBody = (howtoRes.json() as { data: AiChatResponseData }).data;
    expect(howtoBody.blockedIntent).toBeNull();
  });

  it('M-03: never auto-selects assessmentId when >=2 same-name members exist even if only 1 has a 2026 assessment', async () => {
    // 种子里已有一位“林致远（示例）”且有 2026 应缴；现在再建一位同名新会员（无 2026 应缴）
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '林致远（示例）',
        primaryOrgName: '天津银津（示例）新能源材料有限责任公司',
        titleCode: 'VICE_PRESIDENT',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
      },
    });
    expect(createRes.statusCode).toBe(201);

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天电话联系林致远（示例），他说下周一转账',
        preferredYear: 2026,
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;
    const payload = draft.payload as AiCommunicationDraftPayload;

    // 强制保守留空 assessmentId，保留已有 2026 应缴候选，并在 warnings 明确列出全部同名会员
    expect(payload.assessmentId).toBeNull();
    expect(payload.candidateAssessments.length).toBe(1);
    const warningsText = draft.warnings.join(' ');
    expect(warningsText).toContain('林致远（示例）');
    expect(warningsText).toContain('2');
    expect(warningsText).toMatch(/尚未生成|无.*应缴|缺少/);
  });

  it('m-02: strips honorifics (老杨) without auto-selecting single-character surname, and fixes mock verb prefix for org utterances', async () => {
    // 1. “老杨” -> 剥离称谓后为单字姓氏“杨”，列出候选但绝不自动预填 assessmentId
    const laoYangRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天微信联系了老杨，他说本月底前交',
        preferredYear: 2026,
      },
    });
    expect(laoYangRes.statusCode).toBe(201);
    const laoYangDraft = (laoYangRes.json() as { data: AiDraftDto }).data;
    const laoYangPayload = laoYangDraft.payload as AiCommunicationDraftPayload;
    expect(laoYangPayload.assessmentId).toBeNull();
    expect(laoYangPayload.candidateAssessments.length).toBeGreaterThanOrEqual(1);
    expect(laoYangPayload.candidateAssessments.some((c) => c.memberName.includes('杨'))).toBe(true);
    expect(laoYangDraft.warnings.join(' ')).toMatch(/单字姓氏|称谓|人工/);

    // 2. “昨天面谈了天津银津（示例）的负责人” -> 不再误截出 memberNameHint="了天津银津（示例）"，识别为 orgNameHint 并列出相关候选
    const orgUtteranceRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '昨天面谈了天津银津（示例）的负责人，对方表示会尽快核对',
        preferredYear: 2026,
      },
    });
    expect(orgUtteranceRes.statusCode).toBe(201);
    const orgDraft = (orgUtteranceRes.json() as { data: AiDraftDto }).data;
    const orgPayload = orgDraft.payload as AiCommunicationDraftPayload;
    expect(orgPayload.memberNameHint ?? '').not.toMatch(/^了/);
    expect(orgPayload.orgNameHint).toContain('天津银津（示例）');
    expect(orgPayload.candidateAssessments.length).toBeGreaterThanOrEqual(1);
  });

  it('m-03: masks 18-digit ID card numbers in photo draft free text and rejects confirmDraft containing ID card numbers with 400', async () => {
    const idInRemarkPng = createValidPng(64, 48, [
      {
        keyword: 'ChamberDoc',
        text: JSON.stringify({
          documentType: 'APPLICATION_FORM',
          personName: '陈脱敏（示例）',
          gender: 'MALE',
          rawTitleText: '会员',
          primaryOrgName: '天津脱敏科技（示例）有限公司',
          rawUnitTypeText: '企业',
          rawIndustryText: '新材料',
          primaryOrgAddress: `天津市河西区示例路 1 号 证件 ${FAKE_ID_CARD}`,
          remark: `原表备注含身份证号 ${FAKE_ID_CARD}`,
        }),
      },
    ]);

    const mp = buildMultipartPayload({
      filename: 'm03-id-in-remark.png',
      contentType: 'image/png',
      content: idInRemarkPng,
    });
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;
    const payload = draft.payload as AiMemberFromPhotoDraftPayload;

    expect(JSON.stringify(payload)).not.toContain(FAKE_ID_CARD);
    expect(draft.warnings.join(' ')).toContain('身份证号');

    // 确认建档时人工把 18 位身份证号填回 remark -> 400 VALIDATION_ERROR 拒收
    const badConfirm = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'MEMBER_FROM_PHOTO',
        personName: '陈脱敏（示例）',
        primaryOrgName: '天津脱敏科技（示例）有限公司',
        remark: `补充身份证号 ${FAKE_ID_CARD}`,
        attachApprovalFile: false,
      },
    });
    expect(badConfirm.statusCode).toBe(400);
    expect((badConfirm.json() as { error: { code: string; message: string } }).error.code).toBe(
      API_ERROR_CODES.VALIDATION_ERROR,
    );
    expect((badConfirm.json() as { error: { message: string } }).error.message).toContain(
      '身份证号',
    );
  });

  it('m-04: rejects 8-byte PNG, truncated PNG, and malformed JPEG on upload endpoint with 400 and zero disk files written', async () => {
    const filesBefore = await listFilesRecursively(storageDir);

    const eightBytePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const truncatedPng = createValidPng(64, 48).subarray(0, 40);
    const badJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

    const cases = [
      { filename: 'eight.png', contentType: 'image/png', content: eightBytePng },
      { filename: 'trunc.png', contentType: 'image/png', content: truncatedPng },
      { filename: 'nosof.jpg', contentType: 'image/jpeg', content: badJpeg },
    ];

    for (const c of cases) {
      const mp = buildMultipartPayload(c);
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/member-from-photo',
        headers: writeHeaders(chair, { 'content-type': mp.contentType }),
        payload: mp.body,
      });
      expect(res.statusCode, c.filename).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.INVALID_FILE_TYPE,
      );
    }

    const filesAfter = await listFilesRecursively(storageDir);
    expect(filesAfter).toEqual(filesBefore);
  });

  it('M-04 & m-11: resolves deadline suffixes (下周五之前/下周三内) and clears promisedPayDate when replyType !== PROMISED_PAY', async () => {
    class CustomCommProvider extends MockDeterministicAiProvider {
      override async extractStructuredJson<T>(
        input: AiExtractStructuredJsonInput<T>,
      ): Promise<AiStructuredJsonResult<T>> {
        if (input.userPrompt.includes('延期到下月底')) {
          const raw = {
            memberNameHint: '冯安宁（示例）',
            orgNameHint: null,
            year: 2026,
            commDateExpr: '昨天',
            method: 'WECHAT',
            contactPerson: '冯安宁（示例）',
            replyType: 'REQUEST_DEFER',
            promisedPayDateExpr: '下月底以前',
            nextFollowUpDateExpr: null,
            content: '对方表示资金紧张，申请延期到下月底缴纳',
          };
          return {
            data: input.schema.parse(raw),
            rawText: JSON.stringify(raw),
            usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
            model: 'mock-custom',
            provider: 'mock',
            retried: false,
          };
        }
        const raw = {
          memberNameHint: '韩启明（示例）',
          orgNameHint: null,
          year: 2026,
          commDateExpr: '今天',
          method: 'PHONE',
          contactPerson: '韩启明（示例）',
          replyType: 'PROMISED_PAY',
          promisedPayDateExpr: '下周五之前',
          nextFollowUpDateExpr: '下周三内',
          content: '承诺下周五之前对公转账，下周三内跟进',
        };
        return {
          data: input.schema.parse(raw),
          rawText: JSON.stringify(raw),
          usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
          model: 'mock-custom',
          provider: 'mock',
          retried: false,
        };
      }
    }

    const customApp = buildApp({
      pool,
      storage,
      aiProvider: new CustomCommProvider(),
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await customApp.ready();

    try {
      const customChair = await loginAs(customApp, 'chair_demo');

      // M-04: “下周五之前” & “下周三内” 确定性换算
      const c01Res = await customApp.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(customChair),
        payload: {
          utterance: '今天电话联系韩启明（示例），他说下周五之前肯定对公转账，让我下周三内跟进',
          preferredYear: 2026,
        },
      });
      expect(c01Res.statusCode).toBe(201);
      const c01Payload = ((c01Res.json() as { data: AiDraftDto }).data
        .payload) as AiCommunicationDraftPayload;
      expect(c01Payload.promisedPayDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(c01Payload.promisedPayDate).toBe(
        resolveChineseRelativeDate('下周五之前', today, 'PROMISED_PAY_DATE').resolvedDate,
      );
      expect(c01Payload.nextFollowUpDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(c01Payload.nextFollowUpDate).toBe(
        resolveChineseRelativeDate('下周三内', today, 'FOLLOW_UP_DATE').resolvedDate,
      );

      // m-11: REQUEST_DEFER 必须清空 promisedPayDate 并给出 deferralNotice
      const c02Res = await customApp.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(customChair),
        payload: {
          utterance: '昨天微信问了冯安宁（示例），对方说资金紧张想申请延期到下月底交',
          preferredYear: 2026,
        },
      });
      expect(c02Res.statusCode).toBe(201);
      const c02Payload = ((c02Res.json() as { data: AiDraftDto }).data
        .payload) as AiCommunicationDraftPayload;
      expect(c02Payload.replyType).toBe('REQUEST_DEFER');
      expect(c02Payload.promisedPayDate).toBeNull();
      expect(c02Payload.deferralNotice).toContain('正式延期');
    } finally {
      await customApp.close();
    }
  });

  it('m-09 & m-10: grounds payment details in get_member_profile and supports unitTypeCode enum/synonyms/nonEnterpriseOnly in search_members', async () => {
    const auditService = new AuditService(pool);
    const membersService = new MembersService(pool, storage, auditService);
    const duesService = new DuesService(pool, auditService);
    const statsService = new StatsService(pool);
    const workbenchService = new WorkbenchService(pool);
    const registry = new AiReadOnlyToolRegistry({
      membersService,
      duesService,
      statsService,
      workbenchService,
    });

    const chairActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长演示账号',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      sessionId: 't15-tool-session',
      csrfSecret: 't15-tool-csrf',
      permissions: [
        'members:read',
        'members:read_phone',
        'dues:read_full',
        'dues:comm_read',
        'stats:read',
        'workbench:read',
        'ai:use',
      ],
      channel: 'WEB',
      requestId: 't15-tool-test',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };

    // m-09: 杨承远（示例）2026 年有两笔 15000 有效收款和一笔 5000 作废收款
    const profileOut = await registry.execute(
      'get_member_profile',
      JSON.stringify({ keyword: '杨承远（示例）' }),
      chairActor,
      { maskPhoneForLlm: true },
    );
    expect(profileOut.groundedNumbers).toContain(15000);
    expect(profileOut.groundedNumbers).toContain(5000);
    expect(profileOut.groundedNumbers).toContain(2); // 2 笔有效收款
    const duesArr = profileOut.llmPayload['annualDues'] as Array<Record<string, unknown>>;
    const d2026 = duesArr.find((d) => d['year'] === 2026);
    expect(d2026).toBeTruthy();
    expect(d2026!['activePaymentCount']).toBe(2);
    expect(d2026!['voidedPaymentCount']).toBe(1);
    expect(Array.isArray(d2026!['payments'])).toBe(true);

    // m-10: search_members JSON Schema 显式列出 unitTypeCode 枚举与 nonEnterpriseOnly
    const searchDef = registry.getToolDefinitions().find((t) => t.name === 'search_members')!;
    const props = searchDef.parameters['properties'] as Record<string, Record<string, unknown>>;
    expect(props['nonEnterpriseOnly']).toBeTruthy();
    expect(String(props['unitTypeCode']!['description'])).toContain('LAW_FIRM');
    expect(String(props['unitTypeCode']!['description'])).toContain('FINANCIAL_INSTITUTION');

    // nonEnterpriseOnly=true 一步命中律所（白素清）和银行/金融机构（周明轩）
    const nonEntOut = await registry.execute(
      'search_members',
      JSON.stringify({ nonEnterpriseOnly: true }),
      chairActor,
      { maskPhoneForLlm: true },
    );
    const nonEntNames = (nonEntOut.llmPayload['items'] as Array<{ personName: string }>).map(
      (i) => i.personName,
    );
    expect(nonEntNames).toContain('白素清（示例）');
    expect(nonEntNames).toContain('周明轩（示例）');

    // 逗号分隔中文同义词 “律所,银行”
    const synonymOut = await registry.execute(
      'search_members',
      JSON.stringify({ unitTypeCode: '律所,银行' }),
      chairActor,
      { maskPhoneForLlm: true },
    );
    const synNames = (synonymOut.llmPayload['items'] as Array<{ personName: string }>).map(
      (i) => i.personName,
    );
    expect(synNames).toContain('白素清（示例）');
    expect(synNames).toContain('周明轩（示例）');

    // 未知编码返回合法编码对照表提示，帮助模型 1 轮纠偏
    const badCodeOut = await registry.execute(
      'search_members',
      JSON.stringify({ unitTypeCode: 'BANK_BRANCH' }),
      chairActor,
      { maskPhoneForLlm: true },
    );
    expect(badCodeOut.llmPayload['validUnitTypeCodes']).toBeTruthy();
  });

  it('m-12: strips internal UUIDs and /members/<uuid> or /dues/assessments/<uuid> paths from assistant answerText while preserving citations', async () => {
    class LeakyUuidChatProvider extends MockDeterministicAiProvider {
      override async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
        const hasToolMsg = input.messages.some((m) => m.role === 'tool');
        if (!hasToolMsg) {
          return {
            content: null,
            toolCalls: [
              {
                id: 'call_m12',
                name: 'get_member_profile',
                argumentsJson: JSON.stringify({ keyword: '杨承远（示例）' }),
              },
            ],
            usage: { promptTokens: 50, completionTokens: 20, cacheHitTokens: 0 },
            model: 'mock-leaky',
            provider: 'mock',
          };
        }
        const fakeUuid1 = 'f819887e-1234-4567-89ab-cdef01234567';
        const fakeUuid2 = 'a1234567-89ab-4def-8123-456789abcdef';
        return {
          content: `杨承远（示例）（会员编号：${fakeUuid1}）2026 年共收 2 笔有效款，每笔 ¥15,000.00（另作废 1 笔 ¥5,000.00），详情见 /members/${fakeUuid1} 与 /dues/assessments/${fakeUuid2}。`,
          toolCalls: [],
          usage: { promptTokens: 80, completionTokens: 40, cacheHitTokens: 0 },
          model: 'mock-leaky',
          provider: 'mock',
        };
      }

      override async extractFromImage<T>(
        input: AiExtractFromImageInput<T>,
      ): Promise<AiStructuredJsonResult<T>> {
        return super.extractFromImage(input);
      }
    }

    const leakyApp = buildApp({
      pool,
      storage,
      aiProvider: new LeakyUuidChatProvider(),
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await leakyApp.ready();

    try {
      const leakyChair = await loginAs(leakyApp, 'chair_demo');
      const res = await leakyApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(leakyChair),
        payload: { message: '查一下杨承远（示例）2026年收款明细' },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: AiChatResponseData }).data;
      const content = data.assistantMessage.content;
      expect(content).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(content).not.toContain('/members/');
      expect(content).not.toContain('/dues/assessments/');
      // m-09 同时验证：收款明细 15000 / 5000 与笔数 2 / 1 均被锚定，数字校核必须通过
      expect(data.numericCheck.passed).toBe(true);
      expect(data.numericCheck.ungroundedValues).toEqual([]);
      expect(data.citations.some((c) => c.path.startsWith('/members/'))).toBe(true);
    } finally {
      await leakyApp.close();
    }
  });

  it('S-01: hides ai_* systemConfigs from non-admin/non-AI roles (finance/president/exec_vp) while keeping them visible to chair/secretary', async () => {
    for (const s of [chair, secretary]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/config/dictionaries',
        headers: { cookie: s.cookieHeader },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: DictionariesResponseData }).data;
      expect(data.systemConfigs.some((c) => c.key.startsWith('ai_'))).toBe(true);
    }

    for (const s of [finance, president, execVp]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/config/dictionaries',
        headers: { cookie: s.cookieHeader },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: DictionariesResponseData }).data;
      expect(data.systemConfigs.some((c) => c.key.startsWith('ai_'))).toBe(false);
    }
  });
});
