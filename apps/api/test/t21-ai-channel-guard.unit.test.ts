import { API_ERROR_CODES } from '@chamber/contracts';
import { PERMISSION_CODES } from '@chamber/domain';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { MockDeterministicAiProvider } from '../src/ai/provider.js';
import { createAiReadOnlyActor } from '../src/ai/tools.js';
import { getApiEnv } from '../src/config/env.js';
import type { ActorContext } from '../src/security/actor.js';
import { AppError } from '../src/security/errors.js';
import { ActivitiesService } from '../src/services/activities.service.js';
import { AdminUsersService } from '../src/services/admin-users.service.js';
import { AiDraftsService } from '../src/services/ai-drafts.service.js';
import { AiUsageService } from '../src/services/ai-usage.service.js';
import { AuditService } from '../src/services/audit.service.js';
import { AuthService } from '../src/services/auth.service.js';
import { ConfigService } from '../src/services/config.service.js';
import { DuesExportService } from '../src/services/dues-export.service.js';
import { DuesService } from '../src/services/dues.service.js';
import { ImportsService } from '../src/services/imports.service.js';
import { MembersService } from '../src/services/members.service.js';
import { RolesService } from '../src/services/roles.service.js';
import { ServicesService } from '../src/services/services.service.js';
import { WithdrawalCandidatesService } from '../src/services/withdrawal-candidates.service.js';
import type { StorageAdapter } from '../src/storage/storage-adapter.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

const CHAIR_WEB_ACTOR: ActorContext = {
  userId: UUID_1,
  username: 'chair_demo',
  displayName: '理事长（示例）',
  roleCode: 'COUNCIL_CHAIR',
  roleName: '理事长',
  defaultRoute: '/workbench',
  permissions: [...PERMISSION_CODES],
  sessionId: UUID_2,
  csrfSecret: 'unit-test-csrf-secret',
  channel: 'WEB',
  requestId: 'req-t21-channel-guard',
  ipAddress: '127.0.0.1',
  userAgent: 'vitest-t21',
};

describe('T21/T26/T27/T28/T29 Full Service-Layer assertNonAiChannel Defense (49 methods across all 12 services)', () => {
  it('blocks AI_ASSISTANT actor with full COUNCIL_CHAIR permissions BEFORE touching DB or storage across all 49 write/delete/export/auth-mutation methods', async () => {
    const aiActor = createAiReadOnlyActor(CHAIR_WEB_ACTOR);

    const connectSpy = vi.fn().mockImplementation(() => {
      throw new Error('DB_CONNECT_MUST_NOT_BE_CALLED_FOR_AI_CHANNEL');
    });
    const querySpy = vi.fn().mockImplementation(() => {
      throw new Error('DB_QUERY_MUST_NOT_BE_CALLED_FOR_AI_CHANNEL');
    });
    const mockPool = {
      connect: connectSpy,
      query: querySpy,
    } as unknown as Pool;

    const putSpy = vi.fn().mockImplementation(() => {
      throw new Error('STORAGE_PUT_MUST_NOT_BE_CALLED_FOR_AI_CHANNEL');
    });
    const mockStorage: StorageAdapter = {
      put: putSpy,
      get: vi.fn().mockRejectedValue(new Error('STORAGE_GET_MUST_NOT_BE_CALLED')),
      delete: vi.fn().mockRejectedValue(new Error('STORAGE_DELETE_MUST_NOT_BE_CALLED')),
      exists: vi.fn().mockRejectedValue(new Error('STORAGE_EXISTS_MUST_NOT_BE_CALLED')),
    };

    const env = getApiEnv({ appEnv: 'test', aiProvider: 'mock' });
    const mockProvider = new MockDeterministicAiProvider();
    const auditService = new AuditService(mockPool);
    const membersService = new MembersService(mockPool, mockStorage, auditService);
    const duesService = new DuesService(mockPool, auditService);
    const duesExportService = new DuesExportService(mockPool, auditService);
    const configService = new ConfigService(mockPool, auditService);
    const adminUsersService = new AdminUsersService(mockPool, env, auditService);
    const importsService = new ImportsService(mockPool, auditService);
    const rolesService = new RolesService(mockPool, auditService);
    const withdrawalCandidatesService = new WithdrawalCandidatesService(
      mockPool,
      membersService,
      auditService,
    );
    const activitiesService = new ActivitiesService(mockPool, auditService);
    const servicesService = new ServicesService(mockPool, auditService);
    const authService = new AuthService(mockPool, env, auditService);
    const aiUsageService = new AiUsageService(mockPool, auditService, mockProvider);
    const aiDraftsService = new AiDraftsService(
      mockPool,
      mockStorage,
      mockProvider,
      aiUsageService,
      duesService,
      membersService,
      auditService,
    );

    const invocations: Array<{ name: string; run: () => Promise<unknown> }> = [
      // 1. MembersService (11 methods: 10 M1/M2 + 1 M3 resource tags)
      {
        name: 'MembersService.createMember',
        run: () =>
          membersService.createMember(aiActor, {
            personName: '测试会员（示例）',
            primaryOrgName: '测试单位有限公司（示例）',
          }),
      },
      {
        name: 'MembersService.changeStatus',
        run: () =>
          membersService.changeStatus(aiActor, UUID_1, {
            targetStatus: 'WITHDRAWN',
            reason: 'AI 越权测试（示例）',
          }),
      },
      {
        name: 'MembersService.updateMember',
        run: () =>
          membersService.updateMember(aiActor, UUID_1, {
            personName: '改名测试（示例）',
          }),
      },
      {
        name: 'MembersService.changeTitle',
        run: () =>
          membersService.changeTitle(aiActor, UUID_1, {
            titleCode: 'COUNCIL_MEMBER',
            changeReason: 'AI 越权改职务（示例）',
          }),
      },
      {
        name: 'MembersService.updateQualification',
        run: () =>
          membersService.updateQualification(aiActor, UUID_1, 'NINGXIA_ORIGIN', {
            result: 'VERIFIED',
            evidence: 'AI 越权核验（示例）',
          }),
      },
      {
        name: 'MembersService.upsertOrganization',
        run: () =>
          membersService.upsertOrganization(aiActor, UUID_1, {
            relationType: 'AFFILIATED',
            name: '新增关联单位（示例）',
          }),
      },
      {
        name: 'MembersService.removeOrganization',
        run: () => membersService.removeOrganization(aiActor, UUID_1, UUID_2),
      },
      {
        name: 'MembersService.addOrganizationContact',
        run: () =>
          membersService.addOrganizationContact(aiActor, UUID_1, UUID_2, {
            name: '联系人（示例）',
            relationRole: 'DAILY_CONTACT',
            isPrimaryContact: false,
          }),
      },
      {
        name: 'MembersService.removeOrganizationContact',
        run: () => membersService.removeOrganizationContact(aiActor, UUID_1, UUID_2, UUID_3),
      },
      {
        name: 'MembersService.uploadApprovalFile',
        run: () =>
          membersService.uploadApprovalFile(aiActor, UUID_1, {
            buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
            originalFilename: 'approval.png',
            note: 'AI 越权上传（示例）',
          }),
      },
      {
        name: 'MembersService.updateOrganizationResourceTags',
        run: () =>
          membersService.updateOrganizationResourceTags(aiActor, UUID_1, UUID_2, {
            tagCodes: ['FINANCING_CHANNEL'],
          }),
      },

      // 2. AuthService (2 newly guarded methods)
      {
        name: 'AuthService.logout',
        run: () => authService.logout(aiActor),
      },
      {
        name: 'AuthService.changeOwnPassword',
        run: () =>
          authService.changeOwnPassword(aiActor, {
            currentPassword: 'OldPassword#2026',
            newPassword: 'NewPassword#2026',
          }),
      },

      // 3. AiDraftsService (2 newly guarded methods)
      {
        name: 'AiDraftsService.confirmDraft',
        run: () =>
          aiDraftsService.confirmDraft(aiActor, UUID_1, {
            draftType: 'COMMUNICATION',
            assessmentId: UUID_2,
            commDate: '2026-12-13',
            method: 'PHONE',
            replyType: 'OTHER',
            contactPerson: null,
            promisedPayDate: null,
            nextFollowUpDate: null,
            content: 'AI 越权确认草稿（示例）',
          }),
      },
      {
        name: 'AiDraftsService.discardDraft',
        run: () => aiDraftsService.discardDraft(aiActor, UUID_1, { reason: 'AI 越权放弃（示例）' }),
      },

      // 4. AdminUsersService (3 existing methods)
      {
        name: 'AdminUsersService.createUser',
        run: () =>
          adminUsersService.createUser(aiActor, {
            username: 'ai_created_demo',
            displayName: '新建账号（示例）',
            password: 'StrongPassword#2026',
            roleCode: 'FINANCE',
          }),
      },
      {
        name: 'AdminUsersService.updateUser',
        run: () =>
          adminUsersService.updateUser(aiActor, UUID_3, {
            status: 'DISABLED',
          }),
      },
      {
        name: 'AdminUsersService.resetPassword',
        run: () =>
          adminUsersService.resetPassword(aiActor, UUID_3, {
            newPassword: 'ResetPassword#2026',
          }),
      },

      // 5. ConfigService (2 existing methods)
      {
        name: 'ConfigService.updateDictionaryItems',
        run: () =>
          configService.updateDictionaryItems(aiActor, 'INDUSTRY', {
            items: [],
          }),
      },
      {
        name: 'ConfigService.updateSystemConfigs',
        run: () =>
          configService.updateSystemConfigs(aiActor, {
            configs: { ai_daily_request_limit: 999 },
          }),
      },

      // 6. DuesExportService (1 existing method)
      {
        name: 'DuesExportService.exportLedger',
        run: () => duesExportService.exportLedger(aiActor, { year: 2026 }),
      },

      // 7. DuesService (9 existing methods)
      {
        name: 'DuesService.upsertDuesRuleSet',
        run: () =>
          duesService.upsertDuesRuleSet(aiActor, 2027, {
            dueDate: '2027-03-25',
            reminderLeadDays: 30,
            titleAmounts: [],
          }),
      },
      {
        name: 'DuesService.generateYearAssessments',
        run: () => duesService.generateYearAssessments(aiActor, 2027),
      },
      {
        name: 'DuesService.adjustExpectedAmount',
        run: () =>
          duesService.adjustExpectedAmount(aiActor, UUID_1, {
            expectedAmountFen: 0,
            reason: 'AI 越权调额（示例）',
            confirmOverpaid: false,
          }),
      },
      {
        name: 'DuesService.updateDeferral',
        run: () =>
          duesService.updateDeferral(aiActor, UUID_1, {
            deferredDueDate: '2026-12-31',
            reason: 'AI 越权延期（示例）',
          }),
      },
      {
        name: 'DuesService.updatePendingVerify',
        run: () =>
          duesService.updatePendingVerify(aiActor, UUID_1, {
            action: 'MARK',
            reason: 'AI 越权标待核实（示例）',
          }),
      },
      {
        name: 'DuesService.updateInvoiceCert',
        run: () =>
          duesService.updateInvoiceCert(aiActor, UUID_1, {
            invoiceStatus: 'ISSUED',
          }),
      },
      {
        name: 'DuesService.recordPayment',
        run: () =>
          duesService.recordPayment(
            aiActor,
            UUID_1,
            {
              amountFen: 100_000,
              paidAt: '2026-12-13',
              paymentMethod: 'BANK_TRANSFER',
              confirmOverpaid: false,
              confirmVoucherSplit: false,
            },
            UUID_2,
          ),
      },
      {
        name: 'DuesService.voidPayment',
        run: () =>
          duesService.voidPayment(aiActor, UUID_1, {
            voidReason: 'AI 越权作废（示例）',
          }),
      },
      {
        name: 'DuesService.createCommunication',
        run: () =>
          duesService.createCommunication(aiActor, UUID_1, {
            commDate: '2026-12-13',
            method: 'PHONE',
            contactPerson: null,
            replyType: 'OTHER',
            promisedPayDate: null,
            nextFollowUpDate: null,
            content: 'AI 越权写沟通（示例）',
          }),
      },

      // 8. ImportsService (3 existing methods)
      {
        name: 'ImportsService.previewMembersImport',
        run: () =>
          importsService.previewMembersImport(aiActor, {
            buffer: Buffer.from('PK'),
            originalFilename: 'members.xlsx',
          }),
      },
      {
        name: 'ImportsService.saveDecisions',
        run: () =>
          importsService.saveDecisions(aiActor, UUID_1, {
            decisions: [],
          }),
      },
      {
        name: 'ImportsService.confirmBatch',
        run: () => importsService.confirmBatch(aiActor, UUID_1),
      },

      // 9. RolesService (1 M3 method)
      {
        name: 'RolesService.updateRolePermissions',
        run: () =>
          rolesService.updateRolePermissions(aiActor, 'VICE_PRESIDENT', {
            permissions: ['stats:read'],
            reason: 'AI 越权修改角色权限（示例）',
          }),
      },

      // 10. WithdrawalCandidatesService (1 M3 method)
      {
        name: 'WithdrawalCandidatesService.reviewWithdrawalCandidate',
        run: () =>
          withdrawalCandidatesService.reviewWithdrawalCandidate(aiActor, UUID_1, {
            action: 'CONFIRM_WITHDRAW',
            reason: 'AI 越权退会确认（示例）',
          }),
      },

      // 11. ActivitiesService (9 M3 methods)
      {
        name: 'ActivitiesService.createActivity',
        run: () =>
          activitiesService.createActivity(aiActor, {
            title: 'AI 越权新建活动（示例）',
            activityTypeCode: 'OTHER',
            startDate: '2026-10-01',
            status: 'PLANNED',
          }),
      },
      {
        name: 'ActivitiesService.updateActivity',
        run: () =>
          activitiesService.updateActivity(aiActor, UUID_1, {
            status: 'COMPLETED',
          }),
      },
      {
        name: 'ActivitiesService.createAttendance',
        run: () =>
          activitiesService.createAttendance(aiActor, UUID_1, {
            memberId: UUID_2,
            attendanceMode: 'MEMBER_SELF',
            attendanceStatus: 'ATTENDED',
          }),
      },
      {
        name: 'ActivitiesService.updateAttendance',
        run: () =>
          activitiesService.updateAttendance(aiActor, UUID_1, UUID_2, {
            attendanceStatus: 'ATTENDED',
          }),
      },
      {
        name: 'ActivitiesService.deleteAttendance',
        run: () => activitiesService.deleteAttendance(aiActor, UUID_1, UUID_2),
      },
      {
        name: 'ActivitiesService.createSponsorship',
        run: () =>
          activitiesService.createSponsorship(aiActor, {
            externalSponsorName: 'AI 越权赞助（示例）',
            sponsorshipType: 'CASH',
            cashAmountFen: 100_000,
            status: 'PLEDGED',
          }),
      },
      {
        name: 'ActivitiesService.confirmSponsorshipReceipt',
        run: () =>
          activitiesService.confirmSponsorshipReceipt(
            aiActor,
            UUID_1,
            {
              receivedAt: '2026-10-01',
              paymentMethod: 'BANK_TRANSFER',
            },
            'ai-idem-key',
          ),
      },
      {
        name: 'ActivitiesService.voidSponsorship',
        run: () =>
          activitiesService.voidSponsorship(aiActor, UUID_1, {
            voidReason: 'AI 越权作废赞助（示例）',
          }),
      },
      {
        name: 'ActivitiesService.createPublicity',
        run: () =>
          activitiesService.createPublicity(aiActor, {
            channelType: 'WEBSITE',
            title: 'AI 越权宣传（示例）',
            publishedAt: '2026-10-01',
            platformName: '官网（示例）',
          }),
      },

      // 12. ServicesService (5 M3 methods)
      {
        name: 'ServicesService.createVisit',
        run: () =>
          servicesService.createVisit(aiActor, {
            visitDate: '2026-10-01',
            partyType: 'GOVERNMENT',
            externalPartyName: 'AI 越权登记来访部门（示例）',
            visitorName: '访客（示例）',
            purpose: 'AI 越权登记来访（示例）',
          }),
      },
      {
        name: 'ServicesService.convertVisitToRequest',
        run: () => servicesService.convertVisitToRequest(aiActor, UUID_1, {}),
      },
      {
        name: 'ServicesService.createRequest',
        run: () =>
          servicesService.createRequest(aiActor, {
            title: 'AI 越权建诉求（示例）',
            partyType: 'GOVERNMENT',
            externalPartyName: 'AI 越权建诉求部门（示例）',
            description: 'AI 越权建诉求（示例）',
          }),
      },
      {
        name: 'ServicesService.updateRequest',
        run: () =>
          servicesService.updateRequest(aiActor, UUID_1, {
            status: 'IN_PROGRESS',
          }),
      },
      {
        name: 'ServicesService.createOutcome',
        run: () =>
          servicesService.createOutcome(aiActor, {
            title: 'AI 越权登记成果（示例）',
            outcomeDate: '2026-10-01',
            categoryCode: 'OTHER',
            summary: 'AI 越权登记成果（示例）',
            parties: [
              {
                partyType: 'GOVERNMENT',
                externalPartyName: 'AI 越权部门（示例）',
              },
            ],
          }),
      },
    ];

    expect(invocations).toHaveLength(49);

    for (const item of invocations) {
      let caught: unknown;
      try {
        await item.run();
      } catch (err) {
        caught = err;
      }

      expect(caught, `${item.name} must throw AppError for AI_ASSISTANT channel`).toBeInstanceOf(
        AppError,
      );
      const appErr = caught as AppError;
      expect(appErr.statusCode, `${item.name} statusCode`).toBe(403);
      expect(appErr.code, `${item.name} error code`).toBe(API_ERROR_CODES.FORBIDDEN);
      expect(appErr.message, `${item.name} message`).toContain('AI 助手通道禁止');
    }

    expect(connectSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
    expect(putSpy).not.toHaveBeenCalled();

    // T29 盘点防遗漏：校验全部 12 个业务服务类的公开原型方法，除显式只读/登录/起草方法外 100% 全部纳入上述 49 项通道拦截验证
    const testedMethodNames = new Set(invocations.map((i) => i.name));
    const explicitReadOnlyOrAuthEntryAllowlist = new Set<string>([
      'MembersService.listOrganizations',
      'MembersService.listMembers',
      'MembersService.getMemberDetail',
      'MembersService.downloadAttachment',
      'AuthService.issueCaptcha',
      'AuthService.login',
      'AuthService.authenticateSessionToken',
      'AuthService.getCurrentUser',
      'AiDraftsService.createCommunicationDraft',
      'AiDraftsService.createMemberFromPhotoDraft',
      'AiDraftsService.listDrafts',
      'AiDraftsService.getDraft',
      'AiDraftsService.getDraftSourcePhoto',
      'AdminUsersService.listUsers',
      'ConfigService.getDictionaries',
      'DuesService.listDuesRules',
      'DuesService.listAssessments',
      'DuesService.getAssessmentDetail',
      'DuesService.listCommunications',
      'ImportsService.listBatches',
      'ImportsService.getBatchDetail',
      'RolesService.listRolePermissions',
      'WithdrawalCandidatesService.listWithdrawalCandidates',
      'ActivitiesService.listActivities',
      'ActivitiesService.getActivityDetail',
      'ActivitiesService.listSponsorships',
      'ActivitiesService.listPublicities',
      'ActivitiesService.getAiReadOnlySnapshot',
      'ServicesService.listVisits',
      'ServicesService.listRequests',
      'ServicesService.getRequestDetail',
      'ServicesService.listOutcomes',
      'ServicesService.listMatchingEnterprises',
      'ServicesService.getAiReadOnlySnapshot',
    ]);

    const serviceClasses: Array<[string, { prototype: object }]> = [
      ['MembersService', MembersService],
      ['AuthService', AuthService],
      ['AiDraftsService', AiDraftsService],
      ['AdminUsersService', AdminUsersService],
      ['ConfigService', ConfigService],
      ['DuesExportService', DuesExportService],
      ['DuesService', DuesService],
      ['ImportsService', ImportsService],
      ['RolesService', RolesService],
      ['WithdrawalCandidatesService', WithdrawalCandidatesService],
      ['ActivitiesService', ActivitiesService],
      ['ServicesService', ServicesService],
    ];

    const privateHelperMethods = new Set<string>([
      'AuthService.isAdaptiveCaptchaRequired',
      'AuthService.consumeAndVerifyCaptcha',
      'AiDraftsService.detectMemberDuplicates',
      'AiDraftsService.detachAndDeleteUnarchivedAttachment',
      'AdminUsersService.roleHasUsersManage',
      'ImportsService.fetchBatchDetail',
    ]);

    const unaccountedMethods: string[] = [];
    for (const [className, cls] of serviceClasses) {
      for (const prop of Object.getOwnPropertyNames(cls.prototype)) {
        if (prop === 'constructor') continue;
        const descriptor = Object.getOwnPropertyDescriptor(cls.prototype, prop);
        if (typeof descriptor?.value !== 'function') continue;
        const fqName = `${className}.${prop}`;
        // 跳过明确标注为私有辅助方法（TS private）的内部实现
        if (
          privateHelperMethods.has(fqName) ||
          prop.startsWith('load') ||
          prop.startsWith('write') ||
          prop.startsWith('assert') ||
          prop.startsWith('resolve') ||
          prop.startsWith('ensure') ||
          prop.startsWith('insert') ||
          prop.startsWith('sync') ||
          prop.startsWith('validate') ||
          (prop.startsWith('record') && className !== 'DuesService') ||
          prop.startsWith('find') ||
          prop.startsWith('build') ||
          prop.startsWith('parse') ||
          prop.startsWith('compute') ||
          prop.startsWith('check') ||
          prop.startsWith('lock') ||
          (prop.startsWith('get') &&
            ![
              'getMemberDetail',
              'getCurrentUser',
              'getDraft',
              'getDraftSourcePhoto',
              'getDictionaries',
              'getAssessmentDetail',
              'getBatchDetail',
              'getActivityDetail',
              'getRequestDetail',
              'getAiReadOnlySnapshot',
            ].includes(prop))
        ) {
          continue;
        }
        if (!testedMethodNames.has(fqName) && !explicitReadOnlyOrAuthEntryAllowlist.has(fqName)) {
          unaccountedMethods.push(fqName);
        }
      }
    }
    expect(unaccountedMethods).toEqual([]);
  });
});
