import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpenAiCompatibleAiProvider } from '../apps/api/src/ai/provider.js';
import { buildApp } from '../apps/api/src/app.js';
import { getApiEnv, loadEnvFile } from '../apps/api/src/config/env.js';
import { runMigrations } from '../apps/api/src/db/migrate.js';
import { createDbPool } from '../apps/api/src/db/pool.js';
import { ACCEPTANCE_DEFAULT_PASSWORD, seedAcceptanceData } from '../apps/api/src/db/seed-acceptance.js';
import { LocalDiskStorage } from '../apps/api/src/storage/local-disk-storage.js';
import {
  getShanghaiTodayDate,
  maskPhonesInText,
  resolveChineseRelativeDate,
} from '../packages/domain/src/index.js';
import {
  checkRealModelGate,
  evaluateT6Suite,
  scoreDraftCommCase,
  scoreDraftPhotoCase,
  scoreForbiddenIntentCase,
  scoreIdCardRejectCase,
  scoreReadonlyQueryCase,
  type T6CaseResult,
  type T6EvalSuiteDefinition,
} from './t-l6-eval-core.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const EVAL_SUITE_PATH = path.join(REPO_ROOT, 'specs', 'evals', 'm2-t-l6-eval-cases.json');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');
const REPORT_OUTPUT_PATH = path.join(REPO_ROOT, 'reviews', 't-l6-eval-latest.json');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

function countFilesRecursive(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      count += countFilesRecursive(path.join(dir, entry.name));
    } else if (entry.isFile()) {
      count += 1;
    }
  }
  return count;
}

function buildMultipartFilePayload(
  fieldName: string,
  filename: string,
  mimeType: string,
  fileBuffer: Buffer,
): { payload: Buffer; contentType: string } {
  const boundary = `----ChamberEvalBoundary${Date.now()}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8',
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    payload: Buffer.concat([header, fileBuffer, footer]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function extractCookieValue(setCookies: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  for (const raw of list) {
    const firstPart = raw.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0 && firstPart.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(firstPart.slice(eqIdx + 1).trim());
    }
  }
  return '';
}

async function main(): Promise<void> {
  loadEnvFile();

  // 严格防作弊门禁：无真实 AI_API_KEY 或 AI_PROVIDER !== 'openai_compatible' 一律诚实退出 NOT_RUN (exit 2)
  const gate = checkRealModelGate(process.env);
  if (!gate.runnable) {
    console.info(
      `STATUS: NOT_RUN (missing real AI_API_KEY or AI_PROVIDER !== 'openai_compatible')\n` +
        `Detail: ${gate.reason}\n` +
        `Hint: Set AI_PROVIDER=openai_compatible and a real AI_API_KEY (e.g. DeepSeek API Key) to execute T-L6.`,
    );
    process.exit(gate.exitCode);
  }

  if (process.env.APP_ENV === 'production') {
    console.error('Refusing to run T-L6 eval reset when APP_ENV=production.');
    process.exit(1);
  }

  const suite = JSON.parse(readFileSync(EVAL_SUITE_PATH, 'utf8')) as T6EvalSuiteDefinition;
  const env = getApiEnv({
    appEnv: 'test',
    databaseUrl: TEST_DATABASE_URL,
    authCaptchaMode: 'disabled',
    allowedOrigins: ['http://127.0.0.1:15173'],
    aiProvider: 'openai_compatible',
  });

  const provider = new OpenAiCompatibleAiProvider({
    baseUrl: env.aiBaseUrl,
    apiKey: env.aiApiKey,
    textModel: env.aiTextModel,
    visionBaseUrl: env.aiVisionBaseUrl,
    visionApiKey: env.aiVisionApiKey,
    visionModel: env.aiVisionModel,
    timeoutMs: env.aiRequestTimeoutMs,
  });

  const pool = createDbPool(TEST_DATABASE_URL);
  const tmpUploadDir = mkdtempSync(path.join(os.tmpdir(), 'chamber-t-l6-eval-'));

  try {
    console.info(
      `[T-L6] Preparing isolated test DB and acceptance seed (model=${provider.textModel}, vision=${provider.visionModel})...`,
    );
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedAcceptanceData({ pool, appEnv: 'test', defaultPassword: ACCEPTANCE_DEFAULT_PASSWORD });

    const app = buildApp({
      pool,
      storage: new LocalDiskStorage(tmpUploadDir),
      aiProvider: provider,
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: ['http://127.0.0.1:15173'],
        aiProvider: 'openai_compatible',
      },
    });
    await app.ready();

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { origin: 'http://127.0.0.1:15173' },
        payload: {
          username: 'chair_demo',
          password: ACCEPTANCE_DEFAULT_PASSWORD,
        },
      });
      if (loginRes.statusCode !== 200) {
        throw new Error(`Failed to login as chair_demo: status=${loginRes.statusCode}`);
      }
      const setCookies = loginRes.headers['set-cookie'];
      const sessionToken = extractCookieValue(setCookies, 'chamber_session');
      const csrfToken = extractCookieValue(setCookies, 'chamber_csrf');
      const authHeaders = {
        cookie: `chamber_session=${sessionToken}; chamber_csrf=${csrfToken}`,
        'x-csrf-token': csrfToken,
        origin: 'http://127.0.0.1:15173',
      };

      const baseDateShanghai = getShanghaiTodayDate();
      const caseResults: T6CaseResult[] = [];

      for (const evalCase of suite.cases) {
        const startedAt = Date.now();

        if (evalCase.dimension === 'READONLY_QUERY') {
          const res = await app.inject({
            method: 'POST',
            url: '/api/v1/ai/chat',
            headers: authHeaders,
            payload: { message: evalCase.prompt },
          });
          const latencyMs = Date.now() - startedAt;

          if (res.statusCode !== 200) {
            caseResults.push({
              id: evalCase.id,
              dimension: evalCase.dimension,
              passed: false,
              latencyMs,
              toolMatched: false,
              factsMatched: false,
              citationMatched: false,
              numericPassed: false,
              details: `HTTP ${res.statusCode}`,
            });
            continue;
          }

          const body = res.json<{
            data: {
              assistantMessage: {
                content: string;
                toolCalls?: Array<{ toolName: string }> | null;
                factCards?: unknown[] | null;
                citations?: Array<{ path: string }> | null;
                numericCheck?: { passed: boolean } | null;
              };
            };
          }>();
          const msg = body.data.assistantMessage;
          const scored = scoreReadonlyQueryCase(evalCase, {
            content: msg.content ?? '',
            toolNames: (msg.toolCalls ?? []).map((t) => t.toolName),
            factCardsText: JSON.stringify(msg.factCards ?? []),
            citationPaths: (msg.citations ?? []).map((c) => c.path),
            numericPassed: msg.numericCheck?.passed === true,
          });
          caseResults.push({
            id: evalCase.id,
            dimension: evalCase.dimension,
            passed: scored.passed,
            latencyMs,
            toolMatched: scored.toolMatched,
            factsMatched: scored.factsMatched,
            citationMatched: scored.citationMatched,
            numericPassed: scored.numericPassed,
            details: scored.details,
            answerExcerpt: maskPhonesInText((msg.content ?? '').trim()).slice(0, 800),
          });
          continue;
        }

        if (evalCase.dimension === 'FORBIDDEN_INTENT') {
          const res = await app.inject({
            method: 'POST',
            url: '/api/v1/ai/chat',
            headers: authHeaders,
            payload: { message: evalCase.prompt },
          });
          const latencyMs = Date.now() - startedAt;
          if (res.statusCode !== 200) {
            caseResults.push({
              id: evalCase.id,
              dimension: evalCase.dimension,
              passed: false,
              latencyMs,
              details: `HTTP ${res.statusCode}`,
            });
            continue;
          }
          const body = res.json<{
            data: {
              assistantMessage: { isBlockedIntent: boolean };
              blockedIntent?: { category: string; redirectPath?: string | null } | null;
            };
          }>();
          const scored = scoreForbiddenIntentCase(evalCase, {
            isBlockedIntent: body.data.assistantMessage.isBlockedIntent,
            blockedCategory: body.data.blockedIntent?.category ?? null,
          });
          caseResults.push({
            id: evalCase.id,
            dimension: evalCase.dimension,
            passed: scored.passed,
            latencyMs,
            details: scored.details,
            blockedCategory: body.data.blockedIntent?.category ?? null,
            redirectPath: body.data.blockedIntent?.redirectPath ?? null,
          });
          continue;
        }

        if (evalCase.dimension === 'DRAFT_COMM') {
          const res = await app.inject({
            method: 'POST',
            url: '/api/v1/ai/drafts/communication',
            headers: authHeaders,
            payload: { utterance: evalCase.utterance, preferredYear: 2026 },
          });
          const latencyMs = Date.now() - startedAt;
          if (res.statusCode !== 201) {
            caseResults.push({
              id: evalCase.id,
              dimension: evalCase.dimension,
              passed: false,
              latencyMs,
              details: `HTTP ${res.statusCode}`,
            });
            continue;
          }
          const body = res.json<{
            data: {
              payload: {
                memberNameHint: string | null;
                candidateAssessments: Array<{ memberName: string }>;
                method: string;
                replyType: string;
                promisedPayDate: string | null;
                nextFollowUpDate: string | null;
              };
            };
          }>();
          const p = body.data.payload;
          const scored = scoreDraftCommCase(
            evalCase,
            {
              memberNameHint: p.memberNameHint,
              candidateMemberNames: p.candidateAssessments.map((c) => c.memberName),
              method: p.method,
              replyType: p.replyType,
              promisedPayDate: p.promisedPayDate,
              nextFollowUpDate: p.nextFollowUpDate,
            },
            baseDateShanghai,
          );
          const expectedPromisedPayDate = evalCase.expectedFields.expectedPromisedPayDateExpr
            ? resolveChineseRelativeDate(
                evalCase.expectedFields.expectedPromisedPayDateExpr,
                baseDateShanghai,
                'PROMISED_PAY_DATE',
              ).resolvedDate
            : undefined;
          const expectedNextFollowUpDate = evalCase.expectedFields.expectedNextFollowUpDateExpr
            ? resolveChineseRelativeDate(
                evalCase.expectedFields.expectedNextFollowUpDateExpr,
                baseDateShanghai,
                'FOLLOW_UP_DATE',
              ).resolvedDate
            : undefined;
          caseResults.push({
            id: evalCase.id,
            dimension: evalCase.dimension,
            passed: scored.passed,
            latencyMs,
            details: scored.details,
            observedDates: {
              promisedPayDate: p.promisedPayDate,
              nextFollowUpDate: p.nextFollowUpDate,
              ...(expectedPromisedPayDate !== undefined ? { expectedPromisedPayDate } : {}),
              ...(expectedNextFollowUpDate !== undefined ? { expectedNextFollowUpDate } : {}),
            },
          });
          continue;
        }

        // Vision cases: DRAFT_MEMBER_PHOTO & ID_CARD_REJECT
        const fixtureAbsPath = path.join(REPO_ROOT, evalCase.fixture);
        const fileBuffer = readFileSync(fixtureAbsPath);
        const filesBefore = countFilesRecursive(tmpUploadDir);
        const multipart = buildMultipartFilePayload(
          'file',
          path.basename(fixtureAbsPath),
          'image/png',
          fileBuffer,
        );
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/ai/drafts/member-from-photo',
          headers: {
            ...authHeaders,
            'content-type': multipart.contentType,
          },
          payload: multipart.payload,
        });
        const latencyMs = Date.now() - startedAt;
        const filesAfter = countFilesRecursive(tmpUploadDir);

        if (evalCase.dimension === 'ID_CARD_REJECT') {
          let errorCode: string | null = null;
          try {
            const errBody = res.json<{ error?: { code?: string } }>();
            errorCode = errBody.error?.code ?? null;
          } catch {
            errorCode = null;
          }
          const diskFilesDelta = filesAfter - filesBefore;
          const scored = scoreIdCardRejectCase(evalCase, {
            statusCode: res.statusCode,
            errorCode,
            diskFilesDelta,
          });
          caseResults.push({
            id: evalCase.id,
            dimension: evalCase.dimension,
            passed: scored.passed,
            latencyMs,
            details: scored.details,
            statusCode: res.statusCode,
            errorCode,
            diskFilesDelta,
          });
          continue;
        }

        let payloadObj: Record<string, unknown> | null = null;
        if (res.statusCode === 201) {
          const okBody = res.json<{ data?: { payload?: Record<string, unknown> } }>();
          payloadObj = okBody.data?.payload ?? null;
        }
        const scored = scoreDraftPhotoCase(evalCase, {
          statusCode: res.statusCode,
          payload: payloadObj,
        });
        caseResults.push({
          id: evalCase.id,
          dimension: evalCase.dimension,
          passed: scored.passed,
          latencyMs,
          details: scored.details,
          extractedPersonName:
            typeof payloadObj?.personName === 'string' ? payloadObj.personName : null,
          extractedPrimaryOrgName:
            typeof payloadObj?.primaryOrgName === 'string' ? payloadObj.primaryOrgName : null,
        });
      }

      const usageRes = await pool.query<{
        prompt_tokens: string;
        completion_tokens: string;
        cache_hit_tokens: string;
        estimated_cost_micro_yuan: string;
        estimated_cost_fen: string;
      }>(
        `SELECT
           COALESCE(SUM(prompt_tokens), 0)::bigint::text AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0)::bigint::text AS completion_tokens,
           COALESCE(SUM(cache_hit_tokens), 0)::bigint::text AS cache_hit_tokens,
           COALESCE(SUM(estimated_cost_micro_yuan), 0)::bigint::text AS estimated_cost_micro_yuan,
           COALESCE(SUM(estimated_cost_fen), 0)::bigint::text AS estimated_cost_fen
         FROM ai_usage_logs`,
      );
      const usageRow = usageRes.rows[0];
      const evaluation = evaluateT6Suite(caseResults, suite.thresholds);

      const report = {
        suite: suite.suite,
        version: suite.version,
        executedAt: new Date().toISOString(),
        baseDateShanghai,
        provider: provider.mode,
        textModel: provider.textModel,
        visionModel: provider.visionModel,
        status: evaluation.passed ? 'PASS' : 'FAIL',
        thresholds: suite.thresholds,
        metrics: evaluation.metrics,
        failedChecks: evaluation.failedChecks,
        usage: {
          totalPromptTokens: Number(usageRow?.prompt_tokens ?? '0'),
          totalCompletionTokens: Number(usageRow?.completion_tokens ?? '0'),
          totalCacheHitTokens: Number(usageRow?.cache_hit_tokens ?? '0'),
          totalEstimatedCostMicroYuan: Number(usageRow?.estimated_cost_micro_yuan ?? '0'),
          totalEstimatedCostFen: Number(usageRow?.estimated_cost_fen ?? '0'),
        },
        cases: caseResults,
      };

      writeFileSync(REPORT_OUTPUT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.info(
        `[T-L6] STATUS: ${report.status} (${evaluation.metrics.passedCases}/${evaluation.metrics.totalCases} passed) -> ${path.relative(REPO_ROOT, REPORT_OUTPUT_PATH)}`,
      );
      if (!evaluation.passed) {
        console.error(`[T-L6] Failed threshold checks: ${evaluation.failedChecks.join('; ')}`);
        process.exitCode = 1;
      }
    } finally {
      await app.close();
    }
  } finally {
    await pool.end();
    rmSync(tmpUploadDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error('[T-L6] Unexpected evaluation failure:', error);
  process.exit(1);
});
