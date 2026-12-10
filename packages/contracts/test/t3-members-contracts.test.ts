import { describe, expect, it } from 'vitest';
import {
  CreateMemberRequestSchema,
  MemberDetailNoPhoneDtoSchema,
  MemberDetailWithPhoneDtoSchema,
  MemberListItemNoPhoneDtoSchema,
  MemberListItemWithPhoneDtoSchema,
  OrganizationContactNoPhoneDtoSchema,
  OrganizationContactWithPhoneDtoSchema,
  UpdateDictionaryItemsRequestSchema,
  UpdateMemberRequestSchema,
} from '../src/index.js';

const DEMO_UUID_1 = '11111111-1111-4111-8111-111111111111';
const DEMO_UUID_2 = '22222222-2222-4222-8222-222222222222';
const DEMO_UUID_3 = '33333333-3333-4333-8333-333333333333';
const DEMO_UUID_4 = '44444444-4444-4444-8444-444444444444';
const SYNTHETIC_PHONE = '13800005678'; // check-secrets:allow-synthetic-phone

describe('T3 member & dictionary contracts (strict phone stripping & forbidden fields)', () => {
  it('strips phone key completely in NoPhone DTO schemas while keeping phone in WithPhone DTO schemas', () => {
    const rawContact = {
      id: DEMO_UUID_1,
      personId: DEMO_UUID_2,
      personName: '联系人（示例）',
      gender: 'MALE' as const,
      phone: SYNTHETIC_PHONE,
      relationRole: 'DAILY_CONTACT' as const,
      isPrimaryContact: false,
      createdAt: '2026-03-01T00:00:00.000Z',
    };

    const contactNoPhone = OrganizationContactNoPhoneDtoSchema.parse(rawContact);
    expect('phone' in contactNoPhone).toBe(false);

    const contactWithPhone = OrganizationContactWithPhoneDtoSchema.parse(rawContact);
    expect(contactWithPhone.phone).toBe(SYNTHETIC_PHONE);

    const rawListItem = {
      id: DEMO_UUID_1,
      personId: DEMO_UUID_2,
      personName: '张建国（示例）',
      gender: 'MALE' as const,
      phone: SYNTHETIC_PHONE,
      archiveNo: 'TJNX-2026-001',
      membershipStatus: 'NORMAL' as const,
      joinedAt: '2026-01-15',
      approvedAt: '2026-01-20',
      primaryOrgId: DEMO_UUID_3,
      primaryOrgName: '津宁实业有限公司（示例）',
      primaryOrgUnitTypeCode: 'ENTERPRISE',
      primaryOrgUnitTypeLabel: '工商企业',
      primaryOrgIndustryCode: 'MANUFACTURING',
      primaryOrgIndustryLabel: '制造业',
      primaryOrgRawIndustryText: null,
      currentTitleCode: 'COUNCIL_MEMBER' as const,
      currentTitleName: '理事',
      ningxiaOriginResult: 'PENDING' as const,
      tianjinEnterpriseResult: 'PENDING' as const,
      missingInfoCount: 2,
      missingFields: ['QUAL_NINGXIA_ORIGIN', 'QUAL_TIANJIN_ENTERPRISE'] as const,
      affiliatedOrgCount: 0,
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-01T00:00:00.000Z',
    };

    const listNoPhone = MemberListItemNoPhoneDtoSchema.parse(rawListItem);
    expect('phone' in listNoPhone).toBe(false);
    expect(JSON.stringify(listNoPhone)).not.toContain('"phone"');

    const listWithPhone = MemberListItemWithPhoneDtoSchema.parse(rawListItem);
    expect(listWithPhone.phone).toBe(SYNTHETIC_PHONE);

    const rawDetail = {
      id: DEMO_UUID_1,
      personId: DEMO_UUID_2,
      personName: '张建国（示例）',
      gender: 'MALE' as const,
      phone: SYNTHETIC_PHONE,
      archiveNo: 'TJNX-2026-001',
      membershipStatus: 'NORMAL' as const,
      joinedAt: '2026-01-15',
      approvedAt: '2026-01-20',
      remark: '示例备注',
      currentTitleCode: 'COUNCIL_MEMBER' as const,
      currentTitleName: '理事',
      missingInfoCount: 2,
      missingFields: ['QUAL_NINGXIA_ORIGIN', 'QUAL_TIANJIN_ENTERPRISE'] as const,
      primaryOrganization: {
        linkId: DEMO_UUID_4,
        organizationId: DEMO_UUID_3,
        relationType: 'PRIMARY' as const,
        name: '津宁实业有限公司（示例）',
        unitTypeCode: 'ENTERPRISE',
        unitTypeLabel: '工商企业',
        industryCode: 'MANUFACTURING',
        industryLabel: '制造业',
        rawIndustryText: null,
        address: '天津市示例区',
        remark: null,
        contacts: [rawContact],
      },
      affiliatedOrganizations: [],
      qualifications: [],
      titleTenures: [],
      statusHistories: [],
      currentApprovalFile: null,
      approvalFiles: [],
      annualDuesSummaries: [],
      timeline: [],
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-01T00:00:00.000Z',
    };

    const detailNoPhone = MemberDetailNoPhoneDtoSchema.parse(rawDetail);
    expect('phone' in detailNoPhone).toBe(false);
    expect('phone' in detailNoPhone.primaryOrganization.contacts[0]!).toBe(false);
    expect(JSON.stringify(detailNoPhone)).not.toContain('"phone"');

    const detailWithPhone = MemberDetailWithPhoneDtoSchema.parse(rawDetail);
    expect(detailWithPhone.phone).toBe(SYNTHETIC_PHONE);
    expect(detailWithPhone.primaryOrganization.contacts[0]!.phone).toBe(SYNTHETIC_PHONE);
  });

  it('rejects forbidden sensitive personal fields and membershipStatus on member create/update', () => {
    expect(
      CreateMemberRequestSchema.safeParse({
        personName: '李明（示例）',
        primaryOrgName: '津宁商贸有限公司（示例）',
        idCard: '123456199001011234',
      }).success,
    ).toBe(false);

    expect(
      CreateMemberRequestSchema.safeParse({
        personName: '李明（示例）',
        primaryOrgName: '津宁商贸有限公司（示例）',
        politicalStatus: '群众',
      }).success,
    ).toBe(false);

    expect(
      CreateMemberRequestSchema.safeParse({
        personName: '李明（示例）',
        primaryOrgName: '津宁商贸有限公司（示例）',
        education: '本科',
      }).success,
    ).toBe(false);

    expect(
      UpdateMemberRequestSchema.safeParse({
        membershipStatus: 'WITHDRAWN',
      }).success,
    ).toBe(false);
  });

  it('validates dictionary update payload items cleanly', () => {
    const parsed = UpdateDictionaryItemsRequestSchema.parse({
      items: [
        {
          code: 'ENTERPRISE',
          label: '工商企业',
          synonyms: ['企业', '公司', '企业'],
          sortOrder: 10,
          isActive: true,
        },
      ],
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]!.synonyms).toEqual(['企业', '公司']);
  });
});
