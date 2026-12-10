import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  type AiCommunicationDraftPayload,
  type AiDraftDto,
  type AiMemberFromPhotoDraftPayload,
  type MemberDetailDto,
  type PaginatedData,
  type StandardTitleCode,
  type WorkbenchRemindersResponseData,
} from '@chamber/contracts';
import { getShanghaiTodayDate, resolveChineseRelativeDate } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MockDeterministicAiProvider,
  type AiExtractStructuredJsonInput,
  type AiStructuredJsonResult,
} from '../src/ai/provider.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { provisionAppRole } from '../src/db/provision-app-role.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AuditService } from '../src/services/audit.service.js';
import { DuesService } from '../src/services/dues.service.js';
import { MembersService } from '../src/services/members.service.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const DEMO_PASSWORD = 'ChamberDemo#2026';
const T12_APP_ROLE = 'chamber_app_t12';
const T12_APP_ROLE_PASSWORD = 'T12AppRole#2026!Demo';

const SYNTHETIC_PHONE_HAN = '13900007701'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_ZHANG1 = '13900007702'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_ZHANG2 = '13900007703'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_PHOTO = '13900007704'; // check-secrets:allow-synthetic-phone

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

interface ConfirmDraftResponseData {
  draft: AiDraftDto;
  confirmedTargetType: 'DUES_COMMUNICATION' | 'MEMBER';
  confirmedTargetId: string;
  redirectPath: string;
}

function buildRoleDatabaseUrl(baseUrl: string, username: string, password: string): string {
  const parsed = new URL(baseUrl);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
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
    payload: { username, password: DEMO_PASSWORD },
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
  const boundary = '----ChamberT12Boundary543210';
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

// 构造合法的最小 PNG 字节流，支持写入标准 tEXt 文本元数据块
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

function createMinimalPng(textChunks: Array<{ keyword: string; text: string }> = []): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x20, // width 32 (>= 16 for m-04 structural validation)
    0x00, 0x00, 0x00, 0x20, // height 32
    0x08, // bit depth 8
    0x02, // RGB
    0x00, 0x00, 0x00,
  ]);
  const chunks: Buffer[] = [signature, createPngChunk('IHDR', ihdrData)];
  for (const tc of textChunks) {
    const data = Buffer.concat([
      Buffer.from(tc.keyword, 'ascii'),
      Buffer.from([0x00]),
      Buffer.from(tc.text, 'utf8'),
    ]);
    chunks.push(createPngChunk('tEXt', data));
  }
  const idatData = Buffer.from([0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01]);
  chunks.push(createPngChunk('IDAT', idatData));
  chunks.push(createPngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function createMinimalJpeg(): Buffer {
  // 含 SOI + APP0 + SOF0 (32x32) + SOS + EOI 的结构合法 JPEG（满足 m-04 校验）
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    0x00, 0x20, // height 32
    0x00, 0x20, // width 32
    0x01, 0x01, 0x11, 0x00,
  ]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    sof0,
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00]),
    Buffer.from([0xff, 0xd9]),
  ]);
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

async function createMemberViaApi(
  app: FastifyInstance,
  session: LoginSession,
  input: {
    personName: string;
    primaryOrgName: string;
    titleCode?: StandardTitleCode | null;
    phone?: string;
  },
): Promise<{ id: string; primaryOrgId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/members',
    headers: writeHeaders(session),
    payload: {
      personName: input.personName,
      primaryOrgName: input.primaryOrgName,
      titleCode: input.titleCode ?? null,
      phone: input.phone ?? SYNTHETIC_PHONE_HAN,
      primaryOrgUnitTypeCode: 'ENTERPRISE',
      primaryOrgIndustryCode: 'MANUFACTURING',
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as {
    data: { id: string; primaryOrganization: { organizationId: string } };
  };
  return {
    id: body.data.id,
    primaryOrgId: body.data.primaryOrganization.organizationId,
  };
}

class SpyMockDraftProvider extends MockDeterministicAiProvider {
  readonly capturedStructuredPrompts: string[] = [];

  override async extractStructuredJson<T>(
    input: AiExtractStructuredJsonInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    this.capturedStructuredPrompts.push(input.userPrompt);
    return super.extractStructuredJson(input);
  }
}

describe('T12 M2 Communication Drafts & Photo Member Draft Lifecycle Integration Tests (PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let spyProvider: SpyMockDraftProvider;
  let app: FastifyInstance;

  let chair: LoginSession;
  let secretary: LoginSession;
  let finance: LoginSession;
  let president: LoginSession;
  let execVp: LoginSession;
  let vp: LoginSession;

  let hanMemberId: string;
  let hanAssessmentId: string;
  let zhang1AssessmentId: string;
  let zhang2AssessmentId: string;

  const today = getShanghaiTodayDate();
  const targetYear = Number(today.slice(0, 4));

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t12-'));
    storage = new LocalDiskStorage(storageDir);
    spyProvider = new SpyMockDraftProvider();

    app = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
      aiProvider: spyProvider,
    });
    await app.ready();

    chair = await loginAs(app, 'chair_demo');
    secretary = await loginAs(app, 'secretary_demo');
    finance = await loginAs(app, 'finance_demo');
    president = await loginAs(app, 'president_demo');
    execVp = await loginAs(app, 'exec_vp_demo');
    vp = await loginAs(app, 'vp_demo');

    // 预置虚构会员（含 B06 唯一匹配会员、B07 重姓候选会员、B08 重名/相似单位参照）
    const han = await createMemberViaApi(app, chair, {
      personName: '韩启明（示例）',
      primaryOrgName: '津宁新能源（示例）有限公司',
      titleCode: 'COUNCIL_MEMBER',
      phone: SYNTHETIC_PHONE_HAN,
    });
    hanMemberId = han.id;

    const zhang1 = await createMemberViaApi(app, chair, {
      personName: '张明远（示例）',
      primaryOrgName: '津宁远景商贸有限公司（示例）',
      titleCode: 'MEMBER',
      phone: SYNTHETIC_PHONE_ZHANG1,
    });

    const zhang2 = await createMemberViaApi(app, chair, {
      personName: '张明辉（示例）',
      primaryOrgName: '津宁辉腾物流有限公司（示例）',
      titleCode: 'COUNCIL_MEMBER',
      phone: SYNTHETIC_PHONE_ZHANG2,
    });

    // 生成当年度应缴
    const genRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/years/${targetYear}/generate`,
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const assessRes = await pool.query<{ id: string; member_id: string }>(
      `SELECT id, member_id FROM dues_assessments WHERE year = $1`,
      [targetYear],
    );
    const byMember = new Map(assessRes.rows.map((r) => [r.member_id, r.id]));
    hanAssessmentId = byMember.get(hanMemberId)!;
    zhang1AssessmentId = byMember.get(zhang1.id)!;
    zhang2AssessmentId = byMember.get(zhang2.id)!;
    expect(hanAssessmentId).toBeTruthy();
    expect(zhang1AssessmentId).toBeTruthy();
    expect(zhang2AssessmentId).toBeTruthy();
  });

  afterAll(async () => {
    await app.close();
    await rm(storageDir, { recursive: true, force: true });
    await pool.end();
  });

  it('B06: generates communication draft with relative date resolution & future-date protection without touching dues_communications, then confirms via WEB channel', async () => {
    const beforeCommCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM dues_communications`))
        .rows[0]!.cnt,
    );

    // 1. 含相对日期（昨天/下周五/下周三）及手机号（验证 DEC-20 脱敏出库）
    const utterance = `昨天电话联系韩启明（示例）（回电 ${SYNTHETIC_PHONE_HAN}），他说下周五前转账，让我下周三再提醒他`;
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: { utterance, preferredYear: targetYear },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;
    expect(draft.draftType).toBe('COMMUNICATION');
    expect(draft.status).toBe('DRAFT');

    // DEC-20: 发往模型的提示词中手机号必须脱敏
    const lastPrompt = spyProvider.capturedStructuredPrompts.at(-1) ?? '';
    expect(lastPrompt).not.toContain(SYNTHETIC_PHONE_HAN);
    expect(lastPrompt).toContain('139****7701');

    const payload = draft.payload as AiCommunicationDraftPayload;
    const expectedCommDate = resolveChineseRelativeDate('昨天', today, 'COMM_DATE').resolvedDate;
    const expectedPromisedDate = resolveChineseRelativeDate(
      '下周五',
      today,
      'PROMISED_PAY_DATE',
    ).resolvedDate;
    const expectedFollowUpDate = resolveChineseRelativeDate(
      '下周三',
      today,
      'FOLLOW_UP_DATE',
    ).resolvedDate;

    expect(payload.assessmentId).toBe(hanAssessmentId);
    expect(payload.year).toBe(targetYear);
    expect(payload.commDate).toBe(expectedCommDate);
    expect(payload.method).toBe('PHONE');
    expect(payload.replyType).toBe('PROMISED_PAY');
    expect(payload.promisedPayDate).toBe(expectedPromisedDate);
    expect(payload.nextFollowUpDate).toBe(expectedFollowUpDate);

    // 生成草稿阶段绝不写入 dues_communications
    const afterDraftCommCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM dues_communications`))
        .rows[0]!.cnt,
    );
    expect(afterDraftCommCount).toBe(beforeCommCount);

    // 2. 验证未来沟通日期保守保护（“明天” -> 纠正为 today 并附带明确 warning）
    const futureDraftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '明天电话联系韩启明（示例），他说下周五前转账',
        preferredYear: targetYear,
      },
    });
    expect(futureDraftRes.statusCode).toBe(201);
    const futureDraft = (futureDraftRes.json() as { data: AiDraftDto }).data;
    const futurePayload = futureDraft.payload as AiCommunicationDraftPayload;
    expect(futurePayload.commDate).toBe(today);
    expect(futureDraft.warnings.some((w) => w.includes('未来') || w.includes('晚于今天'))).toBe(true);

    // 3. 修改后通过 WEB 通道确认落库
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'COMMUNICATION',
        assessmentId: hanAssessmentId,
        commDate: payload.commDate,
        method: 'PHONE',
        contactPerson: '韩启明（示例）',
        replyType: 'PROMISED_PAY',
        promisedPayDate: payload.promisedPayDate,
        nextFollowUpDate: today, // 改为今天触发工作台跟进提醒联动
        content: '核对后确认：电话联系韩启明（示例），承诺下周五前对公转账',
      },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = (confirmRes.json() as { data: ConfirmDraftResponseData }).data;
    expect(confirmed.confirmedTargetType).toBe('DUES_COMMUNICATION');
    expect(confirmed.confirmedTargetId).toBeTruthy();
    expect(confirmed.redirectPath).toBe(`/dues/assessments/${hanAssessmentId}`);
    expect(confirmed.draft.status).toBe('CONFIRMED');
    expect(confirmed.draft.confirmedTargetId).toBe(confirmed.confirmedTargetId);

    // dues_communications 新增 1 条
    const afterConfirmCommCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM dues_communications`))
        .rows[0]!.cnt,
    );
    expect(afterConfirmCommCount).toBe(beforeCommCount + 1);

    // 工作台提醒同步联动最新沟通记录
    const wbRes = await app.inject({
      method: 'GET',
      url: `/api/v1/workbench/reminders?year=${targetYear}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(wbRes.statusCode).toBe(200);
    const wbData = (wbRes.json() as { data: WorkbenchRemindersResponseData }).data;
    const hanReminder = wbData.actionReminders.find((r) => r.assessmentId === hanAssessmentId);
    expect(hanReminder).toBeTruthy();
    expect(hanReminder?.latestCommunication?.replyType).toBe('PROMISED_PAY');
    expect(hanReminder?.latestCommunication?.promisedPayDate).toBe(payload.promisedPayDate);

    // 审计日志包含 AI_DRAFT_CREATED 与 AI_DRAFT_CONFIRMED
    const auditRes = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY id ASC`,
      [draft.id],
    );
    const actions = auditRes.rows.map((r) => r.action);
    expect(actions).toContain('AI_DRAFT_CREATED');
    expect(actions).toContain('AI_DRAFT_CONFIRMED');

    // 服务层硬防线：AI_ASSISTANT 通道直调 DuesService.createCommunication 与 MembersService.createMember 均被 403 阻断
    const auditService = new AuditService(pool);
    const duesService = new DuesService(pool, auditService);
    const membersService = new MembersService(pool, storage, auditService);
    const aiChannelActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['ai:use', 'dues:comm_write', 'members:write', 'members:read_phone'],
      sessionId: '00000000-0000-0000-0000-000000000001',
      csrfSecret: 'test',
      channel: 'AI_ASSISTANT',
      requestId: 'req-t12-channel-guard',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };

    await expect(
      duesService.createCommunication(aiChannelActor, hanAssessmentId, {
        commDate: today,
        method: 'PHONE',
        contactPerson: null,
        replyType: 'OTHER',
        promisedPayDate: null,
        nextFollowUpDate: null,
        content: '尝试绕过草稿直接写沟通',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

    await expect(
      membersService.createMember(aiChannelActor, {
        personName: '绕过测试（示例）',
        primaryOrgName: '绕过测试公司（示例）',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });
  });

  it('B07: ambiguous/surname-only utterance keeps assessmentId null with candidateAssessments and allows manual selection on confirm', async () => {
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天微信联系姓张的会员，对方表示经营周转困难申请延期缴费',
        preferredYear: targetYear,
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;
    const payload = draft.payload as AiCommunicationDraftPayload;

    expect(payload.assessmentId).toBeNull();
    expect(payload.replyType).toBe('REQUEST_DEFER');
    expect(payload.deferralNotice).toBeTruthy();
    expect(payload.candidateAssessments.length).toBeGreaterThanOrEqual(2);
    const candidateIds = payload.candidateAssessments.map((c) => c.assessmentId);
    expect(candidateIds).toContain(zhang1AssessmentId);
    expect(candidateIds).toContain(zhang2AssessmentId);
    expect(draft.warnings.length).toBeGreaterThan(0);

    // 人工指定张明远（示例）的应缴 ID 确认落库
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'COMMUNICATION',
        assessmentId: zhang1AssessmentId,
        commDate: today,
        method: 'WECHAT',
        contactPerson: '张明远（示例）',
        replyType: 'REQUEST_DEFER',
        content: '微信沟通，会员口头申请延期缴费，待审批后另行在会费页登记延期',
      },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = (confirmRes.json() as { data: ConfirmDraftResponseData }).data;
    expect(confirmed.confirmedTargetType).toBe('DUES_COMMUNICATION');
    expect(confirmed.redirectPath).toBe(`/dues/assessments/${zhang1AssessmentId}`);

    // 口头申请延期不会自动修改 deferred_due_date
    const assessRow = await pool.query<{ deferred_due_date: string | null }>(
      `SELECT deferred_due_date FROM dues_assessments WHERE id = $1`,
      [zhang1AssessmentId],
    );
    expect(assessRow.rows[0]?.deferred_due_date).toBeNull();
  });

  it('B08: extracts member draft from valid application form photo with duplicate warnings & forbidden-field stripping, rejects forbidden confirm fields, and archives approval photo on confirm', async () => {
    const beforeMemberCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM members`)).rows[0]!.cnt,
    );

    // 构造携带 PNG tEXt 元数据的合成虚构申请表图片（含同名会员、相似单位、敏感不采集字段）
    const mockFormJson = JSON.stringify({
      documentType: 'APPLICATION_FORM',
      rawExtractedText: '天津市宁夏商会入会申请表（示例）',
      personName: '韩启明（示例）',
      gender: 'MALE',
      phone: SYNTHETIC_PHONE_PHOTO,
      archiveNo: 'T12-PHOTO-001',
      joinedAt: '2026-03-01',
      approvedAt: '2026-03-05',
      rawTitleText: '副会长',
      primaryOrgName: '津宁新能源（示例）', // 与 津宁新能源（示例）有限公司 触发 SUSPECTED_DUPLICATE_ORG
      rawUnitTypeText: '民营企业',
      rawIndustryText: '新能源',
      primaryOrgAddress: '天津市滨海新区示例路 88 号',
      // 模拟表单上印有敏感不采集项（服务端必须物理剥离并在 warnings 提示）
      idCard: '640100199001010000',
      politicalStatus: '群众',
      education: '本科',
    });
    const pngBuffer = createMinimalPng([{ keyword: 'chamber_mock_json', text: mockFormJson }]);
    const mp = buildMultipartPayload({
      filename: 'b08-sample-application-form.png',
      contentType: 'image/png',
      content: pngBuffer,
    });

    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(uploadRes.statusCode).toBe(201);
    const draft = (uploadRes.json() as { data: AiDraftDto }).data;
    expect(draft.draftType).toBe('MEMBER_FROM_PHOTO');
    expect(draft.status).toBe('DRAFT');
    expect(draft.sourceAttachmentId).toBeTruthy();
    expect(draft.sourceAttachmentUrl).toBe(`/api/v1/ai/drafts/${draft.id}/source-photo`);

    const payload = draft.payload as AiMemberFromPhotoDraftPayload;
    expect(payload.personName).toBe('韩启明（示例）');
    expect(payload.titleCode).toBe('VICE_PRESIDENT');
    expect(payload.primaryOrgUnitTypeCode).toBe('ENTERPRISE');
    expect(payload.phone).toBe(SYNTHETIC_PHONE_PHOTO);
    expect(payload.attachApprovalFileByDefault).toBe(true);

    // 物理剥离敏感字段
    const rawPayloadObj = payload as unknown as Record<string, unknown>;
    expect('idCard' in rawPayloadObj).toBe(false);
    expect('politicalStatus' in rawPayloadObj).toBe(false);
    expect('education' in rawPayloadObj).toBe(false);
    expect(draft.warnings.some((w) => w.includes('过滤') || w.includes('不采集'))).toBe(true);

    // 命中同名会员与疑似重复主单位预警
    expect(payload.duplicateWarnings.some((w) => w.kind === 'SAME_PERSON_NAME')).toBe(true);
    expect(
      payload.duplicateWarnings.some(
        (w) => w.kind === 'SUSPECTED_DUPLICATE_ORG' || w.kind === 'EXACT_ORG_MATCH',
      ),
    ).toBe(true);

    // 此时尚未建档，members 数量零新增
    const afterDraftMemberCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM members`)).rows[0]!.cnt,
    );
    expect(afterDraftMemberCount).toBe(beforeMemberCount);

    // 原图预览接口仅归属人可访问
    const previewRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ai/drafts/${draft.id}/source-photo`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.headers['content-type']).toBe('image/png');
    expect(previewRes.rawPayload.equals(pngBuffer)).toBe(true);

    // 确认请求体夹带禁止收集字段 idCard/politicalStatus/education 必须被 .strict() 拒绝 400
    for (const forbiddenField of [
      { idCard: '640100199001010000' },
      { politicalStatus: '群众' },
      { education: '本科' },
    ]) {
      const badConfirmRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${draft.id}/confirm`,
        headers: writeHeaders(chair),
        payload: {
          draftType: 'MEMBER_FROM_PHOTO',
          personName: '林致远（示例）',
          primaryOrgName: '津宁致远机电有限公司（示例）',
          attachApprovalFile: true,
          ...forbiddenField,
        },
      });
      expect(badConfirmRes.statusCode).toBe(400);
      expect((badConfirmRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.VALIDATION_ERROR,
      );
    }

    // 人工核对改名并正常确认建档（attachApprovalFile: true）
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'MEMBER_FROM_PHOTO',
        personName: '林致远（示例）',
        gender: 'MALE',
        phone: SYNTHETIC_PHONE_PHOTO,
        archiveNo: 'T12-PHOTO-001',
        joinedAt: '2026-03-01',
        approvedAt: '2026-03-05',
        titleCode: 'VICE_PRESIDENT',
        primaryOrgName: '津宁致远机电有限公司（示例）',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'MANUFACTURING',
        attachApprovalFile: true,
        approvalFileNote: '申请表原图签批归档（示例）',
      },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = (confirmRes.json() as { data: ConfirmDraftResponseData }).data;
    expect(confirmed.confirmedTargetType).toBe('MEMBER');
    expect(confirmed.redirectPath).toBe(`/members/${confirmed.confirmedTargetId}`);
    expect(confirmed.draft.status).toBe('CONFIRMED');

    // 验证 members 新增 1 条且会员详情页直接查到已归档的签批文件
    const afterConfirmMemberCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM members`)).rows[0]!.cnt,
    );
    expect(afterConfirmMemberCount).toBe(beforeMemberCount + 1);

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${confirmed.confirmedTargetId}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = (detailRes.json() as { data: MemberDetailDto }).data;
    expect(detail.personName).toBe('林致远（示例）');
    expect(detail.currentApprovalFile).not.toBeNull();
    expect(detail.currentApprovalFile?.attachmentId).toBe(draft.sourceAttachmentId);
    expect(detail.approvalFiles.length).toBe(1);

    // 通过常规 M1 签批下载接口也能直接下载该原图
    const downloadRes = await app.inject({
      method: 'GET',
      url: detail.currentApprovalFile!.downloadUrl,
      headers: { cookie: chair.cookieHeader },
    });
    expect(downloadRes.statusCode).toBe(200);
    expect(downloadRes.rawPayload.equals(pngBuffer)).toBe(true);

    // 同时验证无内嵌元数据的普通合法 JPEG 图片也能返回带（示例）后缀的离线默认申请表草稿
    const plainJpeg = createMinimalJpeg();
    const mpJpeg = buildMultipartPayload({
      filename: 'plain-form.jpg',
      contentType: 'image/jpeg',
      content: plainJpeg,
    });
    const jpegRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mpJpeg.contentType }),
      payload: mpJpeg.body,
    });
    expect(jpegRes.statusCode).toBe(201);
    const jpegDraft = (jpegRes.json() as { data: AiDraftDto }).data;
    const jpegPayload = jpegDraft.payload as AiMemberFromPhotoDraftPayload;
    expect(jpegPayload.personName).toContain('（示例）');
    expect(jpegPayload.primaryOrgName).toContain('（示例）');
  });

  it('B09: rejects forged file extension & PDF with 400, and hard-rejects ID card photo with 422 AI_ID_CARD_REJECTED leaving ZERO disk files, attachments, or drafts', async () => {
    // 1. 伪造后缀（纯文本改名为 .jpg）-> 400 INVALID_FILE_TYPE
    const fakeMp = buildMultipartPayload({
      filename: 'forged.jpg',
      contentType: 'image/jpeg',
      content: Buffer.from('not a real jpeg file', 'utf8'),
    });
    const fakeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': fakeMp.contentType }),
      payload: fakeMp.body,
    });
    expect(fakeRes.statusCode).toBe(400);
    expect((fakeRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.INVALID_FILE_TYPE,
    );

    // 2. PDF 文件被拍照接口拒绝（严格仅 JPEG/PNG）-> 400 INVALID_FILE_TYPE
    const pdfMp = buildMultipartPayload({
      filename: 'application.pdf',
      contentType: 'application/pdf',
      content: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF', 'utf8'),
    });
    const pdfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': pdfMp.contentType }),
      payload: pdfMp.body,
    });
    expect(pdfRes.statusCode).toBe(400);
    expect((pdfRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.INVALID_FILE_TYPE,
    );

    // 3. 合成虚构身份证照片 -> 422 AI_ID_CARD_REJECTED，验证磁盘零残留、数据库零附件零草稿、记录用量与审计
    const filesBefore = await listFilesRecursively(storageDir);
    const attBefore = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM attachments`)).rows[0]!
        .cnt,
    );
    const draftsBefore = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM ai_drafts`)).rows[0]!
        .cnt,
    );

    const idCardPng = createMinimalPng([
      { keyword: 'DocumentType', text: '中华人民共和国居民身份证 公民身份号码 ID_CARD（示例）' },
    ]);
    const idCardMp = buildMultipartPayload({
      filename: 'sample-id-card.png',
      contentType: 'image/png',
      content: idCardPng,
    });

    const idCardRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': idCardMp.contentType }),
      payload: idCardMp.body,
    });
    expect(idCardRes.statusCode).toBe(422);
    expect((idCardRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.AI_ID_CARD_REJECTED,
    );

    const filesAfter = await listFilesRecursively(storageDir);
    const attAfter = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM attachments`)).rows[0]!
        .cnt,
    );
    const draftsAfter = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM ai_drafts`)).rows[0]!
        .cnt,
    );

    // 磁盘严格零残留文件！
    expect(filesAfter).toEqual(filesBefore);
    expect(attAfter).toBe(attBefore);
    expect(draftsAfter).toBe(draftsBefore);

    // ai_usage_logs 记录 REJECTED_ID_CARD
    const usageRes = await pool.query<{ status: string; error_code: string | null }>(
      `SELECT status, error_code
       FROM ai_usage_logs
       WHERE operation_type = 'DRAFT_MEMBER_PHOTO' AND status = 'REJECTED_ID_CARD'
       ORDER BY id DESC LIMIT 1`,
    );
    expect(usageRes.rows[0]?.status).toBe('REJECTED_ID_CARD');
    expect(usageRes.rows[0]?.error_code).toBe(API_ERROR_CODES.AI_ID_CARD_REJECTED);

    // audit_logs 记录 AI_ID_CARD_PHOTO_REJECTED
    const auditRes = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action = 'AI_ID_CARD_PHOTO_REJECTED' ORDER BY id DESC LIMIT 1`,
    );
    expect(auditRes.rows[0]?.action).toBe('AI_ID_CARD_PHOTO_REJECTED');
  });

  it('prevents duplicate confirmation under concurrent requests (FOR UPDATE lock: strictly 1 x 200 + 1 x 409)', async () => {
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天电话联系韩启明（示例），确认下周五转账',
        preferredYear: targetYear,
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;

    const beforeCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM dues_communications`))
        .rows[0]!.cnt,
    );

    const confirmBody = {
      draftType: 'COMMUNICATION',
      assessmentId: hanAssessmentId,
      commDate: today,
      method: 'PHONE',
      contactPerson: '韩启明（示例）',
      replyType: 'PROMISED_PAY',
      promisedPayDate: resolveChineseRelativeDate('下周五', today, 'PROMISED_PAY_DATE').resolvedDate,
      content: '并发防重确认测试（示例）',
    };

    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${draft.id}/confirm`,
        headers: writeHeaders(chair),
        payload: confirmBody,
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${draft.id}/confirm`,
        headers: writeHeaders(chair),
        payload: confirmBody,
      }),
    ]);

    const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const failedResp = r1.statusCode === 409 ? r1 : r2;
    expect((failedResp.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.AI_DRAFT_ALREADY_PROCESSED,
    );

    const afterCount = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM dues_communications`))
        .rows[0]!.cnt,
    );
    expect(afterCount).toBe(beforeCount + 1);
  });

  it('rejects expired draft confirmation with 409 AI_DRAFT_EXPIRED and persists status = EXPIRED', async () => {
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天微信联系韩启明（示例），沟通会费',
        preferredYear: targetYear,
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;

    // 强制置过期
    await pool.query(
      `UPDATE ai_drafts SET expires_at = now() - INTERVAL '2 minutes' WHERE id = $1`,
      [draft.id],
    );

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${draft.id}/confirm`,
      headers: writeHeaders(chair),
      payload: {
        draftType: 'COMMUNICATION',
        assessmentId: hanAssessmentId,
        commDate: today,
        method: 'WECHAT',
        replyType: 'OTHER',
        content: '过期草稿确认测试',
      },
    });
    expect(confirmRes.statusCode).toBe(409);
    expect((confirmRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.AI_DRAFT_EXPIRED,
    );

    const dbRow = await pool.query<{ status: string }>(
      `SELECT status FROM ai_drafts WHERE id = $1`,
      [draft.id],
    );
    expect(dbRow.rows[0]?.status).toBe('EXPIRED');
  });

  it('allows confirming and discarding existing drafts even after daily AI budget circuit breaker trips (429 on new drafts)', async () => {
    // 1. 熔断前先生成 2 条待确认草稿
    const d1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天电话联系韩启明（示例），待熔断后确认',
        preferredYear: targetYear,
      },
    });
    const d2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天电话联系韩启明（示例），待熔断后放弃',
        preferredYear: targetYear,
      },
    });
    expect(d1Res.statusCode).toBe(201);
    expect(d2Res.statusCode).toBe(201);
    const draftToConfirm = (d1Res.json() as { data: AiDraftDto }).data;
    const draftToDiscard = (d2Res.json() as { data: AiDraftDto }).data;

    // 2. 将每日最大调用次数调为 0 触发熔断
    await pool.query(
      `UPDATE system_configs SET value_json = '0'::jsonb WHERE key = 'ai_daily_request_limit'`,
    );

    try {
      // 新建口述草稿 -> 429
      const blockedCommRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(chair),
        payload: { utterance: '今天联系韩启明（示例）', preferredYear: targetYear },
      });
      expect(blockedCommRes.statusCode).toBe(429);
      expect((blockedCommRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.AI_DAILY_BUDGET_EXCEEDED,
      );

      // 新建拍照草稿 -> 429 且零磁盘文件
      const filesBefore = await listFilesRecursively(storageDir);
      const mp = buildMultipartPayload({
        filename: 'blocked-budget.jpg',
        contentType: 'image/jpeg',
        content: createMinimalJpeg(),
      });
      const blockedPhotoRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/member-from-photo',
        headers: writeHeaders(chair, { 'content-type': mp.contentType }),
        payload: mp.body,
      });
      expect(blockedPhotoRes.statusCode).toBe(429);
      expect((blockedPhotoRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.AI_DAILY_BUDGET_EXCEEDED,
      );
      expect(await listFilesRecursively(storageDir)).toEqual(filesBefore);

      // 熔断后确认已有草稿必须成功！
      const confirmRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${draftToConfirm.id}/confirm`,
        headers: writeHeaders(chair),
        payload: {
          draftType: 'COMMUNICATION',
          assessmentId: hanAssessmentId,
          commDate: today,
          method: 'PHONE',
          replyType: 'OTHER',
          content: '预算熔断后仍可正常确认已有草稿',
        },
      });
      expect(confirmRes.statusCode).toBe(200);

      // 熔断后放弃已有草稿必须成功！
      const discardRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${draftToDiscard.id}/discard`,
        headers: writeHeaders(chair),
        payload: { reason: '重复整理，放弃此草稿' },
      });
      expect(discardRes.statusCode).toBe(200);
      expect((discardRes.json() as { data: AiDraftDto }).data.status).toBe('DISCARDED');

      // 再次放弃已放弃草稿返回 409 AI_DRAFT_ALREADY_PROCESSED
      const discardAgainRes = await app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${draftToDiscard.id}/discard`,
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(discardAgainRes.statusCode).toBe(409);
      expect((discardAgainRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.AI_DRAFT_ALREADY_PROCESSED,
      );
    } finally {
      await pool.query(
        `UPDATE system_configs SET value_json = '200'::jsonb WHERE key = 'ai_daily_request_limit'`,
      );
    }
  });

  it('enforces strict cross-user isolation (404), non-ai:use RBAC (403), and works under least-privilege chamber_app role', async () => {
    // 理事长创建一条拍照草稿（带原图）
    const mp = buildMultipartPayload({
      filename: 'chair-only-form.jpg',
      contentType: 'image/jpeg',
      content: createMinimalJpeg(),
    });
    const chairDraftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(chairDraftRes.statusCode).toBe(201);
    const chairDraft = (chairDraftRes.json() as { data: AiDraftDto }).data;

    // 理事长列表可见自己的草稿
    const chairListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/drafts?status=DRAFT&draftType=MEMBER_FROM_PHOTO',
      headers: { cookie: chair.cookieHeader },
    });
    expect(chairListRes.statusCode).toBe(200);
    const chairList = (chairListRes.json() as { data: PaginatedData<AiDraftDto> }).data;
    expect(chairList.items.some((d) => d.id === chairDraft.id)).toBe(true);

    // 秘书长跨用户访问理事长草稿：列表不可见，详情/原图/确认/放弃全部返回 404
    const secListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/drafts',
      headers: { cookie: secretary.cookieHeader },
    });
    expect(secListRes.statusCode).toBe(200);
    const secList = (secListRes.json() as { data: PaginatedData<AiDraftDto> }).data;
    expect(secList.items.some((d) => d.id === chairDraft.id)).toBe(false);

    const secGetRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ai/drafts/${chairDraft.id}`,
      headers: { cookie: secretary.cookieHeader },
    });
    expect(secGetRes.statusCode).toBe(404);

    const secPhotoRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ai/drafts/${chairDraft.id}/source-photo`,
      headers: { cookie: secretary.cookieHeader },
    });
    expect(secPhotoRes.statusCode).toBe(404);

    const secConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${chairDraft.id}/confirm`,
      headers: writeHeaders(secretary),
      payload: {
        draftType: 'MEMBER_FROM_PHOTO',
        personName: '越权确认测试（示例）',
        primaryOrgName: '越权公司（示例）',
        attachApprovalFile: true,
      },
    });
    expect(secConfirmRes.statusCode).toBe(404);

    const secDiscardRes = await app.inject({
      method: 'POST',
      url: `/api/v1/ai/drafts/${chairDraft.id}/discard`,
      headers: writeHeaders(secretary),
      payload: {},
    });
    expect(secDiscardRes.statusCode).toBe(404);

    // 非 ai:use 角色（财务/会长/常务副会长/其他副会长）调用全部草稿端点均返回 403
    for (const deniedSession of [finance, president, execVp, vp]) {
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/ai/drafts',
            headers: { cookie: deniedSession.cookieHeader },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/ai/drafts/${chairDraft.id}`,
            headers: { cookie: deniedSession.cookieHeader },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/ai/drafts/${chairDraft.id}/source-photo`,
            headers: { cookie: deniedSession.cookieHeader },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/ai/drafts/communication',
            headers: writeHeaders(deniedSession),
            payload: { utterance: '今天联系韩启明（示例）' },
          })
        ).statusCode,
      ).toBe(403);

      const deniedMp = buildMultipartPayload({
        filename: 'denied.jpg',
        contentType: 'image/jpeg',
        content: createMinimalJpeg(),
      });
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/ai/drafts/member-from-photo',
            headers: writeHeaders(deniedSession, { 'content-type': deniedMp.contentType }),
            payload: deniedMp.body,
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/ai/drafts/${chairDraft.id}/confirm`,
            headers: writeHeaders(deniedSession),
            payload: {
              draftType: 'MEMBER_FROM_PHOTO',
              personName: '无权角色（示例）',
              primaryOrgName: '无权公司（示例）',
            },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/ai/drafts/${chairDraft.id}/discard`,
            headers: writeHeaders(deniedSession),
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    }

    // 低权限运行角色 chamber_app_t12 完整跑通草稿创建 + 确认落库
    await provisionAppRole({
      pool,
      roleName: T12_APP_ROLE,
      rolePassword: T12_APP_ROLE_PASSWORD,
    });
    const lowPrivPool = new Pool({
      connectionString: buildRoleDatabaseUrl(TEST_DATABASE_URL, T12_APP_ROLE, T12_APP_ROLE_PASSWORD),
    });
    const lowPrivApp = buildApp({
      pool: lowPrivPool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
    });
    await lowPrivApp.ready();

    try {
      const lowSec = await loginAs(lowPrivApp, 'secretary_demo');
      const lowDraftRes = await lowPrivApp.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(lowSec),
        payload: {
          utterance: '今天电话联系韩启明（示例），确认本月缴费',
          preferredYear: targetYear,
        },
      });
      expect(lowDraftRes.statusCode).toBe(201);
      const lowDraft = (lowDraftRes.json() as { data: AiDraftDto }).data;

      const lowConfirmRes = await lowPrivApp.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${lowDraft.id}/confirm`,
        headers: writeHeaders(lowSec),
        payload: {
          draftType: 'COMMUNICATION',
          assessmentId: hanAssessmentId,
          commDate: today,
          method: 'PHONE',
          replyType: 'OTHER',
          content: '低权限 chamber_app 角色草稿确认闭环验证',
        },
      });
      expect(lowConfirmRes.statusCode).toBe(200);
    } finally {
      await lowPrivApp.close();
      await lowPrivPool.end();
    }
  });

  it('handles unrecognized dates, non-standard title/invalid phone/unknown industry conservatively, concurrent photo-draft confirm, and 503 when AI is disabled', async () => {
    // 1. 无法识别的口述相对日期保守置 null 并写入 warnings
    const vagueRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天电话联系韩启明（示例），他说过阵子转账，让我下个月中旬再提醒他',
        preferredYear: targetYear,
      },
    });
    expect(vagueRes.statusCode).toBe(201);
    const vagueDraft = (vagueRes.json() as { data: AiDraftDto }).data;
    const vaguePayload = vagueDraft.payload as AiCommunicationDraftPayload;
    expect(vaguePayload.promisedPayDate).toBeNull();
    expect(vaguePayload.nextFollowUpDate).toBeNull();
    expect(vagueDraft.warnings.some((w) => w.includes('过阵子'))).toBe(true);
    expect(vagueDraft.warnings.some((w) => w.includes('下个月中旬'))).toBe(true);

    // 2. 拍照建档：非标准职务（副秘书长）、非法手机号、未知行业均保守置 null 并保留原文+warnings
    const edgePng = createMinimalPng([
      {
        keyword: 'chamber_mock_json',
        text: JSON.stringify({
          documentType: 'APPLICATION_FORM',
          personName: '沈嘉言（示例）',
          gender: 'FEMALE',
          phone: '1234567',
          rawTitleText: '副秘书长',
          primaryOrgName: '津宁嘉言科创有限公司（示例）',
          rawUnitTypeText: '未知机构类型',
          rawIndustryText: '航天育种前沿技术',
        }),
      },
    ]);
    const edgeMp = buildMultipartPayload({
      filename: 'edge-form.png',
      contentType: 'image/png',
      content: edgePng,
    });
    const edgeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': edgeMp.contentType }),
      payload: edgeMp.body,
    });
    expect(edgeRes.statusCode).toBe(201);
    const edgeDraft = (edgeRes.json() as { data: AiDraftDto }).data;
    const edgePayload = edgeDraft.payload as AiMemberFromPhotoDraftPayload;
    expect(edgePayload.titleCode).toBeNull();
    expect(edgePayload.rawTitleText).toBe('副秘书长');
    expect(edgePayload.phone).toBeNull();
    expect(edgePayload.primaryOrgUnitTypeCode).toBeNull();
    expect(edgePayload.primaryOrgIndustryCode).toBeNull();
    expect(edgePayload.primaryOrgRawIndustryText).toBe('航天育种前沿技术');
    expect(edgeDraft.warnings.some((w) => w.includes('副秘书长'))).toBe(true);
    expect(edgeDraft.warnings.some((w) => w.includes('手机号'))).toBe(true);
    expect(edgeDraft.warnings.some((w) => w.includes('航天育种前沿技术'))).toBe(true);

    // 3. 拍照建档草稿并发双确认：严格 1 次 200 + 1 次 409，members 仅新增 1 条
    const membersBefore = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM members`)).rows[0]!.cnt,
    );
    const photoConfirmPayload = {
      draftType: 'MEMBER_FROM_PHOTO',
      personName: '沈嘉言（示例）',
      gender: 'FEMALE',
      primaryOrgName: '津宁嘉言科创有限公司（示例）',
      primaryOrgRawIndustryText: '航天育种前沿技术',
      attachApprovalFile: true,
    };
    const [pr1, pr2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${edgeDraft.id}/confirm`,
        headers: writeHeaders(chair),
        payload: photoConfirmPayload,
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/ai/drafts/${edgeDraft.id}/confirm`,
        headers: writeHeaders(chair),
        payload: photoConfirmPayload,
      }),
    ]);
    expect([pr1.statusCode, pr2.statusCode].sort((a, b) => a - b)).toEqual([200, 409]);
    const membersAfter = Number(
      (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM members`)).rows[0]!.cnt,
    );
    expect(membersAfter).toBe(membersBefore + 1);

    // 4. AI_PROVIDER=disabled 时草稿生成返回 503 AI_NOT_CONFIGURED
    const disabledApp = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'disabled',
      },
    });
    await disabledApp.ready();
    try {
      const disabledChair = await loginAs(disabledApp, 'chair_demo');
      const rComm = await disabledApp.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(disabledChair),
        payload: { utterance: '今天联系韩启明（示例）' },
      });
      expect(rComm.statusCode).toBe(503);
      expect((rComm.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.AI_NOT_CONFIGURED,
      );

      const mp = buildMultipartPayload({
        filename: 'disabled-test.jpg',
        contentType: 'image/jpeg',
        content: createMinimalJpeg(),
      });
      const rPhoto = await disabledApp.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/member-from-photo',
        headers: writeHeaders(disabledChair, { 'content-type': mp.contentType }),
        payload: mp.body,
      });
      expect(rPhoto.statusCode).toBe(503);
      expect((rPhoto.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.AI_NOT_CONFIGURED,
      );
    } finally {
      await disabledApp.close();
    }
  });
});
