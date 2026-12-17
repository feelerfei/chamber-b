import {
  MEMBERSHIP_STATUS_LABELS,
  SERVICE_OUTCOME_CATEGORIES,
  SERVICE_OUTCOME_CATEGORY_LABELS,
  SERVICE_PARTY_TYPE_LABELS,
  SERVICE_PARTY_TYPES,
  SERVICE_REQUEST_LOG_ACTION_LABELS,
  SERVICE_REQUEST_STATUS_LABELS,
  SERVICE_REQUEST_STATUSES,
  type MatchingEnterpriseMemberLinkDto,
  type ServiceOutcomeCategory,
  type ServicePartyType,
  type ServiceRequestStatus,
  type ServiceVisitDto,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  Award,
  Building2,
  ClipboardList,
  Eye,
  Filter,
  Handshake,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Star,
  Tag,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, configApi, membersApi, servicesApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import {
  formatBeijingDateTime,
  formatFenToYuan,
  getShanghaiTodayIsoDate,
} from '../lib/format';
import {
  computePaginationMeta,
  getAllowedNextRequestStatuses,
  getServicePartyBadgeMeta,
  getServiceRequestStatusBadgeClass,
  isRequestTransitionReasonRequired,
  resolveServicesPageView,
  validateOutcomeAmountInput,
  type ServicesPageTab,
} from '../lib/services-ui';

interface OutcomePartyFormItem {
  clientKey: string;
  partyType: ServicePartyType;
  memberId: string;
  externalPartyName: string;
}

function getMemberLinkPhone(link: MatchingEnterpriseMemberLinkDto): string | null {
  return 'phone' in link ? link.phone : null;
}

function makeYearOptions(): number[] {
  const currentYear = Number(getShanghaiTodayIsoDate().slice(0, 4));
  const years: number[] = [];
  for (let y = currentYear + 1; y >= currentYear - 4; y -= 1) {
    years.push(y);
  }
  return years;
}

export function ServicesPage() {
  const { user, hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const view = resolveServicesPageView(user?.permissions ?? []);
  const canWrite = view.canWriteServices;
  const canReadMembers = hasPermission('members:read');
  const canReadPhone = hasPermission('members:read_phone');
  const today = getShanghaiTodayIsoDate();
  const yearOptions = makeYearOptions();

  const [activeTab, setActiveTab] = useState<ServicesPageTab>('VISITS');
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // ---------------- 来访筛选与登记 ----------------
  const [visitYear, setVisitYear] = useState<string>('');
  const [visitPartyFilter, setVisitPartyFilter] = useState<ServicePartyType | ''>('');
  const [visitKeywordInput, setVisitKeywordInput] = useState('');
  const [visitKeyword, setVisitKeyword] = useState('');

  const [visitModalOpen, setVisitModalOpen] = useState(false);
  const [visitDate, setVisitDate] = useState(today);
  const [visitPartyType, setVisitPartyType] = useState<ServicePartyType>('MEMBER');
  const [visitMemberId, setVisitMemberId] = useState('');
  const [visitExternalName, setVisitExternalName] = useState('');
  const [visitorName, setVisitorName] = useState('');
  const [visitPurpose, setVisitPurpose] = useState('');
  const [visitInternalRemark, setVisitInternalRemark] = useState('');
  const [visitFormError, setVisitFormError] = useState<string | null>(null);

  // 一键转诉求弹窗
  const [convertingVisit, setConvertingVisit] = useState<ServiceVisitDto | null>(null);
  const [convertTitle, setConvertTitle] = useState('');
  const [convertDesc, setConvertDesc] = useState('');
  const [convertNextPlan, setConvertNextPlan] = useState('');
  const [convertNextDate, setConvertNextDate] = useState('');
  const [convertError, setConvertError] = useState<string | null>(null);

  // ---------------- 诉求筛选、新建与详情流转 ----------------
  const [reqYear, setReqYear] = useState<string>('');
  const [reqPartyFilter, setReqPartyFilter] = useState<ServicePartyType | ''>('');
  const [reqStatusFilter, setReqStatusFilter] = useState<ServiceRequestStatus | ''>('');
  const [reqKeywordInput, setReqKeywordInput] = useState('');
  const [reqKeyword, setReqKeyword] = useState('');

  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [reqTitle, setReqTitle] = useState('');
  const [reqPartyType, setReqPartyType] = useState<ServicePartyType>('MEMBER');
  const [reqMemberId, setReqMemberId] = useState('');
  const [reqExternalName, setReqExternalName] = useState('');
  const [reqDesc, setReqDesc] = useState('');
  const [reqNextPlan, setReqNextPlan] = useState('');
  const [reqNextDate, setReqNextDate] = useState('');
  const [reqInternalRemark, setReqInternalRemark] = useState('');
  const [reqFormError, setReqFormError] = useState<string | null>(null);

  // 诉求详情与流转弹窗
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [updStatus, setUpdStatus] = useState<ServiceRequestStatus | ''>('');
  const [updReason, setUpdReason] = useState('');
  const [updNextPlan, setUpdNextPlan] = useState('');
  const [updNextDate, setUpdNextDate] = useState('');
  const [updFollowUpNote, setUpdFollowUpNote] = useState('');
  const [updInternalRemark, setUpdInternalRemark] = useState('');
  const [updPublicReply, setUpdPublicReply] = useState('');
  const [updRating, setUpdRating] = useState<string>('');
  const [updFeedbackComment, setUpdFeedbackComment] = useState('');
  const [updFormError, setUpdFormError] = useState<string | null>(null);

  // ---------------- 服务成果筛选与录入 ----------------
  const [outcomeYear, setOutcomeYear] = useState<string>('');
  const [outcomePartyFilter, setOutcomePartyFilter] = useState<ServicePartyType | ''>('');
  const [outcomeCategoryFilter, setOutcomeCategoryFilter] = useState<ServiceOutcomeCategory | ''>('');
  const [outcomeKeywordInput, setOutcomeKeywordInput] = useState('');
  const [outcomeKeyword, setOutcomeKeyword] = useState('');

  const [outcomeModalOpen, setOutcomeModalOpen] = useState(false);
  const [outcomeTitle, setOutcomeTitle] = useState('');
  const [outcomeDate, setOutcomeDate] = useState(today);
  const [outcomeCategory, setOutcomeCategory] =
    useState<ServiceOutcomeCategory>('FINANCING_MATCH');
  const [outcomeRequestId, setOutcomeRequestId] = useState('');
  const [outcomeSummary, setOutcomeSummary] = useState('');
  const [outcomeAmountYuan, setOutcomeAmountYuan] = useState('');
  const [outcomeAmountBasis, setOutcomeAmountBasis] = useState('');
  const [outcomeInternalRemark, setOutcomeInternalRemark] = useState('');
  const [outcomeParties, setOutcomeParties] = useState<OutcomePartyFormItem[]>([
    { clientKey: 'p-1', partyType: 'MEMBER', memberId: '', externalPartyName: '' },
  ]);
  const [outcomeFormError, setOutcomeFormError] = useState<string | null>(null);

  // ---------------- 企业资源对接筛查 ----------------
  const MATCHING_PAGE_SIZE = 50;
  const [matchIndustry, setMatchIndustry] = useState('');
  const [matchTagCodes, setMatchTagCodes] = useState<string[]>([]);
  const [matchKeywordInput, setMatchKeywordInput] = useState('');
  const [matchKeyword, setMatchKeyword] = useState('');
  const [matchPage, setMatchPage] = useState(1);

  // ---------------- 数据查询 ----------------
  const dictQuery = useQuery({
    queryKey: ['config-dictionaries'],
    queryFn: () => configApi.getDictionaries(),
  });

  const membersOptionsQuery = useQuery({
    queryKey: ['members-picker-options'],
    queryFn: () => membersApi.list({ page: 1, pageSize: 100 }),
    enabled: canWrite && canReadMembers,
  });

  const visitsQuery = useQuery({
    queryKey: ['services-visits', visitYear, visitPartyFilter, visitKeyword],
    queryFn: () =>
      servicesApi.listVisits({
        page: 1,
        pageSize: 50,
        year: visitYear ? Number(visitYear) : undefined,
        partyType: visitPartyFilter || undefined,
        keyword: visitKeyword || undefined,
      }),
    enabled: activeTab === 'VISITS',
  });

  const requestsQuery = useQuery({
    queryKey: ['services-requests', reqYear, reqPartyFilter, reqStatusFilter, reqKeyword],
    queryFn: () =>
      servicesApi.listRequests({
        page: 1,
        pageSize: 50,
        year: reqYear ? Number(reqYear) : undefined,
        partyType: reqPartyFilter || undefined,
        status: reqStatusFilter || undefined,
        keyword: reqKeyword || undefined,
      }),
    enabled: activeTab === 'REQUESTS' || outcomeModalOpen,
  });

  const requestDetailQuery = useQuery({
    queryKey: ['services-request-detail', activeRequestId],
    queryFn: () => servicesApi.getRequest(activeRequestId!),
    enabled: Boolean(activeRequestId),
  });

  const outcomesQuery = useQuery({
    queryKey: [
      'services-outcomes',
      outcomeYear,
      outcomePartyFilter,
      outcomeCategoryFilter,
      outcomeKeyword,
    ],
    queryFn: () =>
      servicesApi.listOutcomes({
        page: 1,
        pageSize: 50,
        year: outcomeYear ? Number(outcomeYear) : undefined,
        partyType: outcomePartyFilter || undefined,
        categoryCode: outcomeCategoryFilter || undefined,
        keyword: outcomeKeyword || undefined,
      }),
    enabled: activeTab === 'OUTCOMES',
  });

  const matchingQuery = useQuery({
    queryKey: [
      'services-matching-enterprises',
      matchIndustry,
      matchTagCodes.join(','),
      matchKeyword,
      matchPage,
    ],
    queryFn: () =>
      servicesApi.listMatchingEnterprises({
        page: matchPage,
        pageSize: MATCHING_PAGE_SIZE,
        industryCode: matchIndustry || undefined,
        resourceTagCodes: matchTagCodes.length > 0 ? matchTagCodes : undefined,
        q: matchKeyword || undefined,
      }),
    enabled: activeTab === 'MATCHING',
  });

  const matchPagination = computePaginationMeta(
    matchingQuery.data?.total ?? 0,
    matchPage,
    MATCHING_PAGE_SIZE,
  );

  // ---------------- 变更操作 ----------------
  const createVisitMutation = useMutation({
    mutationFn: servicesApi.createVisit,
    onSuccess: async () => {
      setVisitModalOpen(false);
      setBannerError(null);
      setBannerSuccess('已登记来访接待记录');
      await queryClient.invalidateQueries({ queryKey: ['services-visits'] });
      await queryClient.invalidateQueries({ queryKey: ['stats-overview'] });
    },
    onError: (err) => {
      setVisitFormError(err instanceof ApiClientError ? err.message : '登记来访失败');
    },
  });

  const convertVisitMutation = useMutation({
    mutationFn: (args: {
      visitId: string;
      payload: Parameters<typeof servicesApi.convertVisitToRequest>[1];
    }) => servicesApi.convertVisitToRequest(args.visitId, args.payload),
    onSuccess: async (created) => {
      setConvertingVisit(null);
      setBannerError(null);
      setBannerSuccess(`已将此来访一键转为待受理诉求「${created.title}」`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['services-visits'] }),
        queryClient.invalidateQueries({ queryKey: ['services-requests'] }),
        queryClient.invalidateQueries({ queryKey: ['stats-overview'] }),
      ]);
      openRequestDetail(created.id, created);
    },
    onError: (err) => {
      setConvertError(err instanceof ApiClientError ? err.message : '转换诉求失败');
    },
  });

  const createRequestMutation = useMutation({
    mutationFn: servicesApi.createRequest,
    onSuccess: async (created) => {
      setReqModalOpen(false);
      setBannerError(null);
      setBannerSuccess(`已登记企业/政府诉求「${created.title}」`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['services-requests'] }),
        queryClient.invalidateQueries({ queryKey: ['stats-overview'] }),
      ]);
    },
    onError: (err) => {
      setReqFormError(err instanceof ApiClientError ? err.message : '新建诉求失败');
    },
  });

  const updateRequestMutation = useMutation({
    mutationFn: (args: {
      requestId: string;
      payload: Parameters<typeof servicesApi.updateRequest>[1];
    }) => servicesApi.updateRequest(args.requestId, args.payload),
    onSuccess: async (updated) => {
      queryClient.setQueryData(['services-request-detail', updated.id], updated);
      setUpdStatus('');
      setUpdReason('');
      setUpdFollowUpNote('');
      setUpdNextPlan(updated.nextPlan ?? '');
      setUpdNextDate(updated.nextFollowUpDate ?? '');
      setUpdInternalRemark(updated.internalRemark ?? '');
      setUpdPublicReply(updated.publicReply ?? '');
      setUpdRating(updated.feedbackRating ? String(updated.feedbackRating) : '');
      setUpdFeedbackComment(updated.feedbackComment ?? '');
      setUpdFormError(null);
      setBannerError(null);
      setBannerSuccess(`已保存诉求「${updated.title}」的流转与跟进记录`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['services-requests'] }),
        queryClient.invalidateQueries({ queryKey: ['stats-overview'] }),
      ]);
    },
    onError: (err) => {
      setUpdFormError(err instanceof ApiClientError ? err.message : '更新诉求失败');
    },
  });

  const createOutcomeMutation = useMutation({
    mutationFn: servicesApi.createOutcome,
    onSuccess: async (created) => {
      setOutcomeModalOpen(false);
      setBannerError(null);
      setBannerSuccess(`已登记服务成果「${created.title}」（已同步关联会员时间线）`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['services-outcomes'] }),
        queryClient.invalidateQueries({ queryKey: ['services-request-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['stats-overview'] }),
      ]);
    },
    onError: (err) => {
      setOutcomeFormError(err instanceof ApiClientError ? err.message : '登记服务成果失败');
    },
  });

  const memberOptions = membersOptionsQuery.data?.items ?? [];
  const activeIndustries = (dictQuery.data?.industries ?? []).filter((d) => d.isActive);
  const activeResourceTags = (dictQuery.data?.resourceTags ?? []).filter((d) => d.isActive);

  // 打开诉求详情并同步表单初值
  const openRequestDetail = (
    requestId: string,
    prefill?: {
      nextPlan: string | null;
      nextFollowUpDate: string | null;
      internalRemark: string | null;
      publicReply: string | null;
      feedbackRating: number | null;
      feedbackComment: string | null;
    },
  ) => {
    setActiveRequestId(requestId);
    setUpdStatus('');
    setUpdReason('');
    setUpdFollowUpNote('');
    setUpdNextPlan(prefill?.nextPlan ?? '');
    setUpdNextDate(prefill?.nextFollowUpDate ?? '');
    setUpdInternalRemark(prefill?.internalRemark ?? '');
    setUpdPublicReply(prefill?.publicReply ?? '');
    setUpdRating(prefill?.feedbackRating ? String(prefill.feedbackRating) : '');
    setUpdFeedbackComment(prefill?.feedbackComment ?? '');
    setUpdFormError(null);
  };

  const handleOpenVisitModal = () => {
    setVisitDate(today);
    setVisitPartyType('MEMBER');
    setVisitMemberId('');
    setVisitExternalName('');
    setVisitorName('');
    setVisitPurpose('');
    setVisitInternalRemark('');
    setVisitFormError(null);
    setVisitModalOpen(true);
  };

  const handleCreateVisitSubmit = (e: FormEvent) => {
    e.preventDefault();
    setVisitFormError(null);
    if (visitPartyType === 'MEMBER' && !visitMemberId) {
      setVisitFormError('请选择来访对应的会员');
      return;
    }
    if (visitPartyType !== 'MEMBER' && !visitExternalName.trim()) {
      setVisitFormError('请填写非会员企业或政府部门名称');
      return;
    }
    if (!visitorName.trim() || !visitPurpose.trim()) {
      setVisitFormError('请填写来访人姓名与来访事由');
      return;
    }
    createVisitMutation.mutate({
      visitDate,
      partyType: visitPartyType,
      memberId: visitPartyType === 'MEMBER' ? visitMemberId : null,
      externalPartyName: visitPartyType !== 'MEMBER' ? visitExternalName.trim() : null,
      visitorName: visitorName.trim(),
      purpose: visitPurpose.trim(),
      internalRemark: visitInternalRemark.trim() || null,
    });
  };

  const handleOpenConvertModal = (visit: ServiceVisitDto) => {
    setConvertingVisit(visit);
    setConvertTitle(`${visit.visitorName}来访诉求：${visit.purpose.slice(0, 60)}`);
    setConvertDesc(visit.purpose);
    setConvertNextPlan('');
    setConvertNextDate('');
    setConvertError(null);
  };

  const handleConvertSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!convertingVisit) return;
    setConvertError(null);
    convertVisitMutation.mutate({
      visitId: convertingVisit.id,
      payload: {
        title: convertTitle.trim() || null,
        description: convertDesc.trim() || null,
        nextPlan: convertNextPlan.trim() || null,
        nextFollowUpDate: convertNextDate || null,
      },
    });
  };

  const handleOpenReqModal = () => {
    setReqTitle('');
    setReqPartyType('MEMBER');
    setReqMemberId('');
    setReqExternalName('');
    setReqDesc('');
    setReqNextPlan('');
    setReqNextDate('');
    setReqInternalRemark('');
    setReqFormError(null);
    setReqModalOpen(true);
  };

  const handleCreateReqSubmit = (e: FormEvent) => {
    e.preventDefault();
    setReqFormError(null);
    if (!reqTitle.trim() || !reqDesc.trim()) {
      setReqFormError('请填写诉求标题与诉求说明');
      return;
    }
    if (reqPartyType === 'MEMBER' && !reqMemberId) {
      setReqFormError('请选择对应会员');
      return;
    }
    if (reqPartyType !== 'MEMBER' && !reqExternalName.trim()) {
      setReqFormError('请填写非会员企业或政府部门名称');
      return;
    }
    createRequestMutation.mutate({
      title: reqTitle.trim(),
      partyType: reqPartyType,
      memberId: reqPartyType === 'MEMBER' ? reqMemberId : null,
      externalPartyName: reqPartyType !== 'MEMBER' ? reqExternalName.trim() : null,
      description: reqDesc.trim(),
      nextPlan: reqNextPlan.trim() || null,
      nextFollowUpDate: reqNextDate || null,
      internalRemark: reqInternalRemark.trim() || null,
    });
  };

  const handleUpdateRequestSubmit = (e: FormEvent) => {
    e.preventDefault();
    const detail = requestDetailQuery.data;
    if (!detail) return;
    setUpdFormError(null);

    if (updStatus && isRequestTransitionReasonRequired(detail.status, updStatus) && !updReason.trim()) {
      setUpdFormError(
        `变更为「${SERVICE_REQUEST_STATUS_LABELS[updStatus]}」或重新打开诉求时必须填写明确原因`,
      );
      return;
    }

    const parsedRating = updRating ? Number(updRating) : null;
    updateRequestMutation.mutate({
      requestId: detail.id,
      payload: {
        ...(updStatus ? { status: updStatus } : {}),
        ...(updReason.trim() ? { reason: updReason.trim() } : {}),
        nextPlan: updNextPlan.trim() || null,
        nextFollowUpDate: updNextDate || null,
        internalRemark: updInternalRemark.trim() || null,
        publicReply: updPublicReply.trim() || null,
        feedbackRating: parsedRating,
        feedbackComment: updFeedbackComment.trim() || null,
        ...(updFollowUpNote.trim() ? { followUpNote: updFollowUpNote.trim() } : {}),
      },
    });
  };

  const handleOpenOutcomeModal = () => {
    setOutcomeTitle('');
    setOutcomeDate(today);
    setOutcomeCategory('FINANCING_MATCH');
    setOutcomeRequestId('');
    setOutcomeSummary('');
    setOutcomeAmountYuan('');
    setOutcomeAmountBasis('');
    setOutcomeInternalRemark('');
    setOutcomeParties([
      {
        clientKey: `p-${Date.now()}`,
        partyType: 'MEMBER',
        memberId: '',
        externalPartyName: '',
      },
    ]);
    setOutcomeFormError(null);
    setOutcomeModalOpen(true);
  };

  const handleCreateOutcomeSubmit = (e: FormEvent) => {
    e.preventDefault();
    setOutcomeFormError(null);

    if (!outcomeTitle.trim() || !outcomeSummary.trim()) {
      setOutcomeFormError('请填写成果标题与成果概述');
      return;
    }

    const amountCheck = validateOutcomeAmountInput(outcomeAmountYuan, outcomeAmountBasis);
    if (!amountCheck.ok) {
      setOutcomeFormError(amountCheck.message);
      return;
    }

    if (outcomeParties.length === 0) {
      setOutcomeFormError('请至少关联 1 家企业或政府部门');
      return;
    }

    for (let i = 0; i < outcomeParties.length; i += 1) {
      const p = outcomeParties[i]!;
      if (p.partyType === 'MEMBER' && !p.memberId) {
        setOutcomeFormError(`第 ${i + 1} 家关联对象为会员，请选择具体会员`);
        return;
      }
      if (p.partyType !== 'MEMBER' && !p.externalPartyName.trim()) {
        setOutcomeFormError(`第 ${i + 1} 家关联对象请填写单位或部门名称`);
        return;
      }
    }

    createOutcomeMutation.mutate({
      title: outcomeTitle.trim(),
      outcomeDate,
      categoryCode: outcomeCategory,
      requestId: outcomeRequestId || null,
      summary: outcomeSummary.trim(),
      amountFen: amountCheck.amountFen,
      amountBasis: amountCheck.amountBasis,
      internalRemark: outcomeInternalRemark.trim() || null,
      parties: outcomeParties.map((p) => ({
        partyType: p.partyType,
        memberId: p.partyType === 'MEMBER' ? p.memberId : null,
        externalPartyName: p.partyType !== 'MEMBER' ? p.externalPartyName.trim() : null,
      })),
    });
  };

  const toggleMatchTag = (code: string) => {
    setMatchPage(1);
    setMatchTagCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const activeReqDetail = requestDetailQuery.data;
  const allowedNextStatuses = activeReqDetail
    ? getAllowedNextRequestStatuses(activeReqDetail.status)
    : [];
  const reasonRequiredForNext =
    activeReqDetail && updStatus
      ? isRequestTransitionReasonRequired(activeReqDetail.status, updStatus)
      : false;

  return (
    <AppShell
      title="来访、诉求与服务成果"
      subtitle="区分会员/非会员/政府三类服务对象，实现来访一键转诉求、6 态闭环跟进、多企业去重服务成果与资源标签筛查"
    >
      <div className="space-y-4">
        {!canWrite ? (
          <div
            data-testid="services-readonly-banner"
            className="rounded-xl border border-bronze/40 bg-bronze-soft/70 px-4 py-2.5 text-xs text-ink flex items-center gap-2"
          >
            <Eye className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
            <span>
              当前账号对来访接待、诉求跟进、服务成果与企业筛查具备<strong>只读查看权限</strong>，
              如需登记或推进办理请联系理事长或秘书长。
            </span>
          </div>
        ) : null}

        {bannerError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/30 bg-red-50 px-4 py-3 text-xs text-status-overdue"
          >
            {bannerError}
          </div>
        ) : null}

        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/30 bg-emerald-50 px-4 py-3 text-xs text-status-paid"
          >
            {bannerSuccess}
          </div>
        ) : null}

        {/* 顶部 4 个 Tab 导航 */}
        <div
          role="tablist"
          aria-label="来访与服务功能切换"
          className="flex flex-wrap gap-2 rounded-xl border border-warm-border bg-warm-card p-2"
        >
          <button
            type="button"
            role="tab"
            data-testid="services-tab-visits"
            aria-selected={activeTab === 'VISITS'}
            onClick={() => setActiveTab('VISITS')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'VISITS' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
            来访接待
          </button>
          <button
            type="button"
            role="tab"
            data-testid="services-tab-requests"
            aria-selected={activeTab === 'REQUESTS'}
            onClick={() => setActiveTab('REQUESTS')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'REQUESTS' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" aria-hidden="true" />
            诉求跟进
          </button>
          <button
            type="button"
            role="tab"
            data-testid="services-tab-outcomes"
            aria-selected={activeTab === 'OUTCOMES'}
            onClick={() => setActiveTab('OUTCOMES')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'OUTCOMES' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Award className="w-3.5 h-3.5" aria-hidden="true" />
            服务成果
          </button>
          <button
            type="button"
            role="tab"
            data-testid="services-tab-matching"
            aria-selected={activeTab === 'MATCHING'}
            onClick={() => setActiveTab('MATCHING')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'MATCHING' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Tag className="w-3.5 h-3.5" aria-hidden="true" />
            企业资源筛查
          </button>
        </div>

        {/* ================================================================ */}
        {/* TAB 1：来访接待 */}
        {/* ================================================================ */}
        {activeTab === 'VISITS' ? (
          <section className="space-y-4">
            {/* 三类对象分统计卡片 */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              {SERVICE_PARTY_TYPES.map((pt) => {
                const meta = getServicePartyBadgeMeta(pt);
                const count = visitsQuery.data?.byPartyType[pt] ?? 0;
                return (
                  <button
                    key={pt}
                    type="button"
                    onClick={() => setVisitPartyFilter((cur) => (cur === pt ? '' : pt))}
                    className={`rounded-xl border p-3.5 text-left transition-colors ${
                      visitPartyFilter === pt
                        ? 'border-pine bg-pine/5'
                        : 'border-warm-border bg-warm-card hover:bg-warm-paper/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      <span className="text-[11px] text-ink-muted">点击筛选</span>
                    </div>
                    <div className="mt-2 text-xl font-bold text-pine tabular-nums">{count} 次</div>
                  </button>
                );
              })}
            </div>

            {/* 筛选与登记操作栏 */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="来访年度筛选"
                  value={visitYear}
                  onChange={(e) => setVisitYear(e.target.value)}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部年度</option>
                  {yearOptions.map((y) => (
                    <option key={y} value={String(y)}>
                      {y} 年
                    </option>
                  ))}
                </select>
                <select
                  aria-label="来访对象类型筛选"
                  value={visitPartyFilter}
                  onChange={(e) => setVisitPartyFilter(e.target.value as ServicePartyType | '')}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部三类对象</option>
                  {SERVICE_PARTY_TYPES.map((pt) => (
                    <option key={pt} value={pt}>
                      {SERVICE_PARTY_TYPE_LABELS[pt]}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={visitKeywordInput}
                    onChange={(e) => setVisitKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setVisitKeyword(visitKeywordInput.trim());
                    }}
                    placeholder="搜索来访人/单位/事由"
                    className="w-40 sm:w-52 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => setVisitKeyword(visitKeywordInput.trim())}
                    className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    <Search className="w-3.5 h-3.5" aria-hidden="true" />
                    查询
                  </button>
                </div>
              </div>

              {canWrite ? (
                <button
                  type="button"
                  data-testid="services-create-visit-btn"
                  onClick={handleOpenVisitModal}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  登记来访接待
                </button>
              ) : null}
            </div>

            {/* 来访列表 */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-4">
              {visitsQuery.isPending ? (
                <div className="p-8 text-center text-xs text-ink-muted">正在加载来访记录...</div>
              ) : visitsQuery.isError ? (
                <div className="p-6 text-center text-xs text-status-overdue">
                  加载来访记录失败：{visitsQuery.error instanceof Error ? visitsQuery.error.message : '未知错误'}
                </div>
              ) : (visitsQuery.data?.items.length ?? 0) === 0 ? (
                <div className="p-8 text-center text-xs text-ink-muted">暂无符合条件的来访接待记录。</div>
              ) : (
                <div className="space-y-3">
                  {visitsQuery.data!.items.map((visit) => {
                    const partyMeta = getServicePartyBadgeMeta(visit.partyType);
                    return (
                      <div
                        key={visit.id}
                        className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-pine tabular-nums">
                                {visit.visitDate}
                              </span>
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${partyMeta.badgeClass}`}
                              >
                                {partyMeta.label}
                              </span>
                              <span className="font-semibold text-ink break-words">
                                {visit.partyDisplayName}
                              </span>
                            </div>
                            <div className="text-ink-muted break-words">
                              来访人：<span className="text-ink font-medium">{visit.visitorName}</span>
                              {' · '}接待人：{visit.hostDisplayName}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {visit.convertedRequestId ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveTab('REQUESTS');
                                  openRequestDetail(visit.convertedRequestId!);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-status-paid/30 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-status-paid hover:bg-emerald-100"
                              >
                                已转诉求 · 查看详情
                              </button>
                            ) : canWrite ? (
                              <button
                                type="button"
                                data-testid={`convert-visit-btn-${visit.id}`}
                                onClick={() => handleOpenConvertModal(visit)}
                                className="inline-flex items-center gap-1 rounded-lg bg-pine px-2.5 py-1 text-[11px] font-medium text-white hover:bg-pine-hover"
                              >
                                <ArrowRightLeft className="w-3 h-3" aria-hidden="true" />
                                一键转诉求
                              </button>
                            ) : (
                              <span className="rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] text-ink-muted">
                                未转诉求
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="text-ink break-words">来访事由：{visit.purpose}</div>
                        {visit.internalRemark ? (
                          <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5 text-[11px] text-ink-muted break-words">
                            <span className="font-medium text-amber-800">内部备注：</span>
                            {visit.internalRemark}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        ) : null}

        {/* ================================================================ */}
        {/* TAB 2：诉求跟进（6 态流转 + 内外备注物理隔离 + 1–5 星反馈） */}
        {/* ================================================================ */}
        {activeTab === 'REQUESTS' ? (
          <section className="space-y-4">
            {/* 6 态分布卡片 */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
              {SERVICE_REQUEST_STATUSES.map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setReqStatusFilter((cur) => (cur === st ? '' : st))}
                  className={`rounded-xl border p-2.5 text-left transition-colors ${
                    reqStatusFilter === st
                      ? 'border-pine bg-pine/5'
                      : 'border-warm-border bg-warm-card hover:bg-warm-paper/50'
                  }`}
                >
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${getServiceRequestStatusBadgeClass(st)}`}
                  >
                    {SERVICE_REQUEST_STATUS_LABELS[st]}
                  </span>
                  <div className="mt-1.5 text-lg font-bold text-pine tabular-nums">
                    {requestsQuery.data?.byStatus[st] ?? 0}
                  </div>
                </button>
              ))}
            </div>

            {/* 筛选与新建诉求 */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="诉求年度筛选"
                  value={reqYear}
                  onChange={(e) => setReqYear(e.target.value)}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部年度</option>
                  {yearOptions.map((y) => (
                    <option key={y} value={String(y)}>
                      {y} 年
                    </option>
                  ))}
                </select>
                <select
                  aria-label="诉求对象类型筛选"
                  value={reqPartyFilter}
                  onChange={(e) => setReqPartyFilter(e.target.value as ServicePartyType | '')}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部三类对象</option>
                  {SERVICE_PARTY_TYPES.map((pt) => (
                    <option key={pt} value={pt}>
                      {SERVICE_PARTY_TYPE_LABELS[pt]}（{requestsQuery.data?.byPartyType[pt] ?? 0}）
                    </option>
                  ))}
                </select>
                <select
                  aria-label="诉求状态筛选"
                  value={reqStatusFilter}
                  onChange={(e) => setReqStatusFilter(e.target.value as ServiceRequestStatus | '')}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部 6 种状态</option>
                  {SERVICE_REQUEST_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {SERVICE_REQUEST_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={reqKeywordInput}
                    onChange={(e) => setReqKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setReqKeyword(reqKeywordInput.trim());
                    }}
                    placeholder="搜索诉求标题/单位"
                    className="w-40 sm:w-48 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => setReqKeyword(reqKeywordInput.trim())}
                    className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    <Search className="w-3.5 h-3.5" aria-hidden="true" />
                    查询
                  </button>
                </div>
              </div>

              {canWrite ? (
                <button
                  type="button"
                  data-testid="services-create-request-btn"
                  onClick={handleOpenReqModal}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  新建诉求
                </button>
              ) : null}
            </div>

            {/* 诉求列表 */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-4">
              {requestsQuery.isPending ? (
                <div className="p-8 text-center text-xs text-ink-muted">正在加载诉求列表...</div>
              ) : requestsQuery.isError ? (
                <div className="p-6 text-center text-xs text-status-overdue">
                  加载诉求失败：{requestsQuery.error instanceof Error ? requestsQuery.error.message : '未知错误'}
                </div>
              ) : (requestsQuery.data?.items.length ?? 0) === 0 ? (
                <div className="p-8 text-center text-xs text-ink-muted">暂无符合条件的诉求记录。</div>
              ) : (
                <div className="space-y-3">
                  {requestsQuery.data!.items.map((req) => {
                    const partyMeta = getServicePartyBadgeMeta(req.partyType);
                    return (
                      <div
                        key={req.id}
                        className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${getServiceRequestStatusBadgeClass(req.status)}`}
                              >
                                {SERVICE_REQUEST_STATUS_LABELS[req.status]}
                              </span>
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${partyMeta.badgeClass}`}
                              >
                                {partyMeta.label}
                              </span>
                              <span className="font-semibold text-pine break-words">
                                {req.title}
                              </span>
                            </div>
                            <div className="text-ink-muted break-words">
                              对象：<span className="text-ink font-medium">{req.partyDisplayName}</span>
                              {' · '}负责人：{req.ownerDisplayName}
                              {req.nextFollowUpDate ? ` · 下次跟进：${req.nextFollowUpDate}` : ''}
                            </div>
                          </div>

                          <button
                            type="button"
                            data-testid={`open-request-detail-${req.id}`}
                            onClick={() => openRequestDetail(req.id, req)}
                            className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-[11px] font-medium text-pine hover:bg-warm-paper shrink-0"
                          >
                            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                            {canWrite ? '详情与状态推进' : '查看详情'}
                          </button>
                        </div>

                        <div className="text-ink break-words">{req.description}</div>

                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink-muted">
                          {req.nextPlan ? <span className="break-words">下一步：{req.nextPlan}</span> : null}
                          {req.feedbackRating ? (
                            <span className="inline-flex items-center gap-0.5 font-medium text-amber-700">
                              <Star className="w-3 h-3 fill-amber-400 text-amber-500" aria-hidden="true" />
                              企业评价：{req.feedbackRating} 星
                            </span>
                          ) : null}
                          {req.publicReply ? (
                            <span className="text-status-paid">已填写对外公开回复</span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        ) : null}

        {/* ================================================================ */}
        {/* TAB 3：服务成果（多企业去重 + 未知金额不填 0） */}
        {/* ================================================================ */}
        {activeTab === 'OUTCOMES' ? (
          <section className="space-y-4">
            {/* 去重成果总览 KPI（DEC-29） */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-pine">
                  <Award className="w-4 h-4 text-bronze" aria-hidden="true" />
                  服务成果去重统计（DEC-29：跨企业成果按项去重，未知金额独立计数绝不填 0）
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-warm-border bg-warm-paper/50 p-3 space-y-1">
                  <div className="text-[11px] text-ink-muted">全局去重成果总数</div>
                  <div
                    data-testid="outcomes-total-count"
                    className="text-lg font-bold text-pine tabular-nums"
                  >
                    {outcomesQuery.data?.summary.totalOutcomeCount ?? 0} 项
                  </div>
                </div>
                <div className="rounded-lg border border-warm-border bg-warm-paper/50 p-3 space-y-1">
                  <div className="text-[11px] text-ink-muted">去重已知金额合计</div>
                  <div
                    data-testid="outcomes-known-amount"
                    className="text-lg font-bold text-status-paid tabular-nums break-words"
                  >
                    {formatFenToYuan(outcomesQuery.data?.summary.knownAmountTotalFen ?? 0)}
                  </div>
                </div>
                <div className="rounded-lg border border-warm-border bg-warm-paper/50 p-3 space-y-1">
                  <div className="text-[11px] text-ink-muted">已知金额成果项数</div>
                  <div className="text-lg font-bold text-ink tabular-nums">
                    {outcomesQuery.data?.summary.knownAmountOutcomeCount ?? 0} 项
                  </div>
                </div>
                <div className="rounded-lg border border-amber-300/60 bg-amber-50/50 p-3 space-y-1">
                  <div className="text-[11px] text-amber-800">未填金额项数（存 NULL）</div>
                  <div
                    data-testid="outcomes-unknown-count"
                    className="text-lg font-bold text-status-deferred tabular-nums"
                  >
                    {outcomesQuery.data?.summary.unknownAmountOutcomeCount ?? 0} 项
                  </div>
                </div>
              </div>

              {/* 三类对象分计 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                {SERVICE_PARTY_TYPES.map((pt) => {
                  const meta = getServicePartyBadgeMeta(pt);
                  const bucket = outcomesQuery.data?.summary.byPartyType[pt];
                  return (
                    <div
                      key={pt}
                      className="rounded-lg border border-warm-border bg-white p-3 space-y-1"
                    >
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                      >
                        涉及{meta.label}
                      </span>
                      <div className="font-semibold text-ink tabular-nums">
                        {bucket?.outcomeCount ?? 0} 项 · 已知金额{' '}
                        {formatFenToYuan(bucket?.knownAmountTotalFen ?? 0)}
                      </div>
                      <div className="text-[11px] text-ink-muted tabular-nums">
                        已知 {bucket?.knownAmountOutcomeCount ?? 0} 项 · 未填金额{' '}
                        {bucket?.unknownAmountOutcomeCount ?? 0} 项
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="text-[11px] text-ink-muted">
                口径说明：单条成果如同时关联多家会员企业与政府部门，各对象类别统计分别计入 1 次，但全局合计严格按成果去重，绝不按企业数翻倍。
              </div>
            </div>

            {/* 筛选与录入 */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="成果年度筛选"
                  value={outcomeYear}
                  onChange={(e) => setOutcomeYear(e.target.value)}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部年度</option>
                  {yearOptions.map((y) => (
                    <option key={y} value={String(y)}>
                      {y} 年
                    </option>
                  ))}
                </select>
                <select
                  aria-label="成果对象类型筛选"
                  value={outcomePartyFilter}
                  onChange={(e) => setOutcomePartyFilter(e.target.value as ServicePartyType | '')}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部三类对象</option>
                  {SERVICE_PARTY_TYPES.map((pt) => (
                    <option key={pt} value={pt}>
                      {SERVICE_PARTY_TYPE_LABELS[pt]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="成果类别筛选"
                  value={outcomeCategoryFilter}
                  onChange={(e) =>
                    setOutcomeCategoryFilter(e.target.value as ServiceOutcomeCategory | '')
                  }
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部成果类别</option>
                  {SERVICE_OUTCOME_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {SERVICE_OUTCOME_CATEGORY_LABELS[cat]}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={outcomeKeywordInput}
                    onChange={(e) => setOutcomeKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setOutcomeKeyword(outcomeKeywordInput.trim());
                    }}
                    placeholder="搜索成果标题/企业"
                    className="w-40 sm:w-48 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                  <button
                    type="button"
                    onClick={() => setOutcomeKeyword(outcomeKeywordInput.trim())}
                    className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    <Search className="w-3.5 h-3.5" aria-hidden="true" />
                    查询
                  </button>
                </div>
              </div>

              {canWrite ? (
                <button
                  type="button"
                  data-testid="services-create-outcome-btn"
                  onClick={handleOpenOutcomeModal}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  登记服务成果
                </button>
              ) : null}
            </div>

            {/* 成果列表 */}
            <div className="rounded-xl border border-warm-border bg-warm-card p-4">
              {outcomesQuery.isPending ? (
                <div className="p-8 text-center text-xs text-ink-muted">正在加载服务成果...</div>
              ) : outcomesQuery.isError ? (
                <div className="p-6 text-center text-xs text-status-overdue">
                  加载服务成果失败：{outcomesQuery.error instanceof Error ? outcomesQuery.error.message : '未知错误'}
                </div>
              ) : (outcomesQuery.data?.items.length ?? 0) === 0 ? (
                <div className="p-8 text-center text-xs text-ink-muted">暂无符合条件的服务成果记录。</div>
              ) : (
                <div className="space-y-3">
                  {outcomesQuery.data!.items.map((outcome) => (
                    <div
                      key={outcome.id}
                      className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-pine tabular-nums">
                              {outcome.outcomeDate}
                            </span>
                            <span className="rounded-full bg-teal-50 border border-teal-300 px-2 py-0.5 text-[10px] font-medium text-teal-800">
                              {SERVICE_OUTCOME_CATEGORY_LABELS[outcome.categoryCode]}
                            </span>
                            <span className="font-semibold text-ink break-words">
                              {outcome.title}
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          {outcome.amountFen !== null ? (
                            <div>
                              <div className="font-bold text-status-paid tabular-nums">
                                {formatFenToYuan(outcome.amountFen)}
                              </div>
                              <div className="text-[11px] text-ink-muted">
                                口径：{outcome.amountBasis}
                              </div>
                            </div>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-status-deferred">
                              未填金额（不填 0）
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-ink break-words">{outcome.summary}</div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[11px] text-ink-muted">
                          关联对象（{outcome.parties.length} 家）：
                        </span>
                        {outcome.parties.map((p) => {
                          const meta = getServicePartyBadgeMeta(p.partyType);
                          return (
                            <span
                              key={p.id}
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                            >
                              {p.partyDisplayName}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  <div
                    data-testid="matching-enterprises-pagination"
                    className="pt-3 border-t border-warm-border flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted"
                  >
                    <span data-testid="matching-enterprises-page-info" className="tabular-nums">
                      第 {matchPagination.page} / {matchPagination.totalPages} 页 · 共{' '}
                      {matchPagination.total} 家企业（每页 {matchPagination.pageSize} 家）
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid="matching-enterprises-prev-btn"
                        disabled={!matchPagination.hasPrev || matchingQuery.isFetching}
                        onClick={() => setMatchPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper disabled:opacity-50"
                      >
                        上一页
                      </button>
                      <button
                        type="button"
                        data-testid="matching-enterprises-next-btn"
                        disabled={!matchPagination.hasNext || matchingQuery.isFetching}
                        onClick={() =>
                          setMatchPage((p) => Math.min(matchPagination.totalPages, p + 1))
                        }
                        className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper disabled:opacity-50"
                      >
                        下一页
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        ) : null}

        {/* ================================================================ */}
        {/* TAB 4：企业资源对接筛查（行业 + 资源标签，无权绝不显示手机号） */}
        {/* ================================================================ */}
        {activeTab === 'MATCHING' ? (
          <section className="space-y-4">
            <div className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-pine">
                <Filter className="w-4 h-4 text-bronze" aria-hidden="true" />
                按所属行业与企业资源标签精准筛查候选对接企业
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="筛选所属行业"
                  value={matchIndustry}
                  onChange={(e) => {
                    setMatchIndustry(e.target.value);
                    setMatchPage(1);
                  }}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                >
                  <option value="">全部标准行业</option>
                  {activeIndustries.map((ind) => (
                    <option key={ind.code} value={ind.code}>
                      {ind.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={matchKeywordInput}
                  onChange={(e) => setMatchKeywordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setMatchKeyword(matchKeywordInput.trim());
                      setMatchPage(1);
                    }
                  }}
                  placeholder="搜索企业名或会员姓名"
                  className="w-44 sm:w-56 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                />
                <button
                  type="button"
                  onClick={() => {
                    setMatchKeyword(matchKeywordInput.trim());
                    setMatchPage(1);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                >
                  <Search className="w-3.5 h-3.5" aria-hidden="true" />
                  筛选
                </button>
                {matchIndustry || matchTagCodes.length > 0 || matchKeyword ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMatchIndustry('');
                      setMatchTagCodes([]);
                      setMatchKeywordInput('');
                      setMatchKeyword('');
                      setMatchPage(1);
                    }}
                    className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink-muted hover:bg-warm-paper"
                  >
                    重置筛选
                  </button>
                ) : null}
              </div>

              {/* 多选资源标签 */}
              <div className="space-y-1.5">
                <div className="text-[11px] text-ink-muted">
                  资源标签（勾选多项时需企业同时具备全部所选标签）：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeResourceTags.map((tag) => {
                    const selected = matchTagCodes.includes(tag.code);
                    return (
                      <button
                        key={tag.code}
                        type="button"
                        onClick={() => toggleMatchTag(tag.code)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          selected
                            ? 'border-pine bg-pine text-white'
                            : 'border-warm-border bg-warm-paper/60 text-ink hover:bg-warm-paper'
                        }`}
                      >
                        <Tag className="w-3 h-3" aria-hidden="true" />
                        {tag.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-warm-border bg-warm-card p-4">
              {matchingQuery.isPending ? (
                <div className="p-8 text-center text-xs text-ink-muted">正在筛查匹配企业...</div>
              ) : matchingQuery.isError ? (
                <div className="p-6 text-center text-xs text-status-overdue">
                  加载企业资源筛查失败：{matchingQuery.error instanceof Error ? matchingQuery.error.message : '未知错误'}
                </div>
              ) : (matchingQuery.data?.total ?? 0) === 0 ? (
                <div className="p-8 text-center text-xs text-ink-muted">
                  暂无符合当前行业与资源标签条件的会员企业。
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <div data-testid="matching-enterprises-summary">
                      共筛选出{' '}
                      <strong className="text-pine tabular-nums">{matchingQuery.data!.total}</strong>{' '}
                      家匹配企业单位（涉及{' '}
                      <strong className="text-pine tabular-nums">
                        {matchingQuery.data!.totalMemberLinks}
                      </strong>{' '}
                      条会员关联）
                    </div>
                    <div className="text-[11px] tabular-nums">
                      当前第 {matchPagination.page} / {matchPagination.totalPages} 页
                    </div>
                  </div>
                  {matchingQuery.data!.items.map((ent) => (
                    <div
                      key={ent.organizationId}
                      data-testid={`matching-enterprise-card-${ent.organizationId}`}
                      className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2.5 text-xs"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Building2 className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
                          <span className="font-semibold text-pine break-words">
                            {ent.organizationName}
                          </span>
                          {ent.unitTypeLabel ? (
                            <span className="rounded bg-white border border-warm-border px-1.5 py-0.5 text-[10px] text-ink-muted">
                              {ent.unitTypeLabel}
                            </span>
                          ) : null}
                          <span className="rounded bg-white border border-warm-border px-1.5 py-0.5 text-[10px] text-ink-muted">
                            行业：{ent.industryLabel ?? '未填'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {ent.resourceTags.length === 0 ? (
                            <span className="text-[11px] text-ink-muted">暂无资源标签</span>
                          ) : (
                            ent.resourceTags.map((tag) => (
                              <span
                                key={tag.code}
                                className="inline-flex items-center rounded-full bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[10px] font-medium text-bronze"
                              >
                                {tag.label}
                              </span>
                            ))
                          )}
                        </div>
                      </div>

                      <div className="space-y-1.5 border-t border-warm-border/70 pt-2">
                        <div className="text-[11px] font-medium text-ink-muted">
                          关联会员（{ent.memberLinks.length} 人）
                        </div>
                        <div className="space-y-1.5">
                          {ent.memberLinks.map((link) => {
                            const phone = getMemberLinkPhone(link);
                            return (
                              <div
                                key={`${ent.organizationId}-${link.memberId}-${link.relationType}`}
                                className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 rounded-lg border border-warm-border/70 bg-white px-2.5 py-2"
                              >
                                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                  <span className="font-medium text-ink break-words">
                                    {link.memberName}
                                  </span>
                                  {link.currentTitleLabel ? (
                                    <span className="text-[11px] text-ink-muted">
                                      （{link.currentTitleLabel}）
                                    </span>
                                  ) : null}
                                  <span className="rounded bg-warm-paper border border-warm-border px-1.5 py-0.5 text-[10px] text-ink-muted">
                                    {link.relationType === 'PRIMARY' ? '主单位' : '关联单位'}
                                  </span>
                                  <span className="rounded bg-emerald-50 border border-status-paid/30 px-1.5 py-0.5 text-[10px] text-status-paid">
                                    {MEMBERSHIP_STATUS_LABELS[link.membershipStatus]}
                                  </span>
                                  {canReadPhone && phone ? (
                                    <span className="text-[11px] text-ink-muted tabular-nums">
                                      手机：{phone}
                                    </span>
                                  ) : null}
                                </div>
                                {canReadMembers ? (
                                  <Link
                                    to={`/members/${link.memberId}`}
                                    className="inline-flex items-center justify-center rounded-lg border border-warm-border bg-warm-paper/60 px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper shrink-0"
                                  >
                                    查看会员档案 →
                                  </Link>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ))}
                  <div
                    data-testid="matching-enterprises-pagination"
                    className="pt-3 border-t border-warm-border flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted"
                  >
                    <span data-testid="matching-enterprises-page-info" className="tabular-nums">
                      第 {matchPagination.page} / {matchPagination.totalPages} 页 · 共{' '}
                      {matchPagination.total} 家企业（每页 {matchPagination.pageSize} 家）
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid="matching-enterprises-prev-btn"
                        disabled={!matchPagination.hasPrev || matchingQuery.isFetching}
                        onClick={() => setMatchPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper disabled:opacity-50"
                      >
                        上一页
                      </button>
                      <button
                        type="button"
                        data-testid="matching-enterprises-next-btn"
                        disabled={!matchPagination.hasNext || matchingQuery.isFetching}
                        onClick={() =>
                          setMatchPage((p) => Math.min(matchPagination.totalPages, p + 1))
                        }
                        className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper disabled:opacity-50"
                      >
                        下一页
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        ) : null}
      </div>

      {/* ================================================================== */}
      {/* 弹窗 1：登记来访接待 */}
      {/* ================================================================== */}
      <ModalDialog
        open={visitModalOpen}
        onOpenChange={setVisitModalOpen}
        title="登记来访接待"
        description="严格区分会员企业、非会员企业与政府部门三类服务对象并独立统计。"
        size="lg"
      >
        <form onSubmit={handleCreateVisitSubmit} className="space-y-3 text-xs">
          {visitFormError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {visitFormError}
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                来访日期 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="date"
                required
                max={today}
                value={visitDate}
                onChange={(e) => setVisitDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                服务对象类别 <span className="text-status-overdue">*</span>
              </span>
              <select
                value={visitPartyType}
                onChange={(e) => setVisitPartyType(e.target.value as ServicePartyType)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {SERVICE_PARTY_TYPES.map((pt) => (
                  <option key={pt} value={pt}>
                    {SERVICE_PARTY_TYPE_LABELS[pt]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {visitPartyType === 'MEMBER' ? (
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                关联会员 <span className="text-status-overdue">*</span>
              </span>
              <select
                required
                value={visitMemberId}
                onChange={(e) => setVisitMemberId(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                <option value="">请选择会员档案</option>
                {memberOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.personName} — {m.primaryOrgName}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                {visitPartyType === 'GOVERNMENT' ? '政府部门名称' : '非会员企业名称'}{' '}
                <span className="text-status-overdue">*</span>
              </span>
              <input
                type="text"
                required
                value={visitExternalName}
                onChange={(e) => setVisitExternalName(e.target.value)}
                placeholder={
                  visitPartyType === 'GOVERNMENT' ? '如 某区招商促进局' : '如 外部企业全称'
                }
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          )}

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              来访人姓名 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="text"
              required
              value={visitorName}
              onChange={(e) => setVisitorName(e.target.value)}
              placeholder="请填写来访人姓名或称呼"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              来访事由 <span className="text-status-overdue">*</span>
            </span>
            <textarea
              required
              rows={3}
              value={visitPurpose}
              onChange={(e) => setVisitPurpose(e.target.value)}
              placeholder="请简述来访交流事项、诉求背景或合作意向"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">内部备注（仅内部留存）</span>
            <textarea
              rows={2}
              value={visitInternalRemark}
              onChange={(e) => setVisitInternalRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setVisitModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createVisitMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createVisitMutation.isPending ? '保存中...' : '确认登记'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* ================================================================== */}
      {/* 弹窗 2：来访一键转诉求 */}
      {/* ================================================================== */}
      <ModalDialog
        open={Boolean(convertingVisit)}
        onOpenChange={(open) => {
          if (!open) setConvertingVisit(null);
        }}
        title="来访一键转为诉求"
        description="系统采用事务行锁防重，每条来访仅能转为 1 条待受理诉求。"
      >
        <form onSubmit={handleConvertSubmit} className="space-y-3 text-xs">
          {convertError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {convertError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">诉求标题</span>
            <input
              type="text"
              value={convertTitle}
              onChange={(e) => setConvertTitle(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">诉求详细说明</span>
            <textarea
              rows={3}
              value={convertDesc}
              onChange={(e) => setConvertDesc(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">下一步跟进计划</span>
              <input
                type="text"
                value={convertNextPlan}
                onChange={(e) => setConvertNextPlan(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">下次跟进日期</span>
              <input
                type="date"
                value={convertNextDate}
                onChange={(e) => setConvertNextDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setConvertingVisit(null)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={convertVisitMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {convertVisitMutation.isPending ? '转换中...' : '确认转为诉求'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* ================================================================== */}
      {/* 弹窗 3：直接新建诉求 */}
      {/* ================================================================== */}
      <ModalDialog
        open={reqModalOpen}
        onOpenChange={setReqModalOpen}
        title="新建企业 / 政府诉求"
        description="初始状态为「待受理」，后续按 6 态受控状态机推进并全程留痕。"
        size="lg"
      >
        <form onSubmit={handleCreateReqSubmit} className="space-y-3 text-xs">
          {reqFormError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {reqFormError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              诉求标题 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="text"
              required
              value={reqTitle}
              onChange={(e) => setReqTitle(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">服务对象类别</span>
              <select
                value={reqPartyType}
                onChange={(e) => setReqPartyType(e.target.value as ServicePartyType)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {SERVICE_PARTY_TYPES.map((pt) => (
                  <option key={pt} value={pt}>
                    {SERVICE_PARTY_TYPE_LABELS[pt]}
                  </option>
                ))}
              </select>
            </label>

            {reqPartyType === 'MEMBER' ? (
              <label className="block space-y-1">
                <span className="font-medium text-ink">
                  关联会员 <span className="text-status-overdue">*</span>
                </span>
                <select
                  required
                  value={reqMemberId}
                  onChange={(e) => setReqMemberId(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="">请选择会员档案</option>
                  {memberOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.personName} — {m.primaryOrgName}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="block space-y-1">
                <span className="font-medium text-ink">
                  单位或部门名称 <span className="text-status-overdue">*</span>
                </span>
                <input
                  type="text"
                  required
                  value={reqExternalName}
                  onChange={(e) => setReqExternalName(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            )}
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              诉求详细说明 <span className="text-status-overdue">*</span>
            </span>
            <textarea
              required
              rows={3}
              value={reqDesc}
              onChange={(e) => setReqDesc(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">下一步计划</span>
              <input
                type="text"
                value={reqNextPlan}
                onChange={(e) => setReqNextPlan(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">下次跟进日期</span>
              <input
                type="date"
                value={reqNextDate}
                onChange={(e) => setReqNextDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">内部备注（仅内部留存）</span>
            <textarea
              rows={2}
              value={reqInternalRemark}
              onChange={(e) => setReqInternalRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setReqModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createRequestMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createRequestMutation.isPending ? '保存中...' : '提交诉求'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* ================================================================== */}
      {/* 弹窗 4：诉求详情、6 态流转、内外备注物理隔离分区与日志时间线 */}
      {/* ================================================================== */}
      <ModalDialog
        open={Boolean(activeRequestId)}
        onOpenChange={(open) => {
          if (!open) setActiveRequestId(null);
        }}
        title={activeReqDetail ? `诉求详情：${activeReqDetail.title}` : '诉求详情'}
        description="遵循 DEC-30：内部备注与对外公开回复严格分字段物理隔离，每次状态流转全程留痕。"
        size="lg"
      >
        {requestDetailQuery.isPending || !activeReqDetail ? (
          <div className="p-6 text-center text-xs text-ink-muted">正在加载诉求详情...</div>
        ) : (
          <div className="space-y-4 text-xs">
            {/* 基本信息 */}
            <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-3 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${getServiceRequestStatusBadgeClass(activeReqDetail.status)}`}
                >
                  当前状态：{SERVICE_REQUEST_STATUS_LABELS[activeReqDetail.status]}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${getServicePartyBadgeMeta(activeReqDetail.partyType).badgeClass}`}
                >
                  {SERVICE_PARTY_TYPE_LABELS[activeReqDetail.partyType]}
                </span>
                <span className="font-semibold text-ink">{activeReqDetail.partyDisplayName}</span>
              </div>
              <div className="text-ink break-words">{activeReqDetail.description}</div>
              <div className="text-[11px] text-ink-muted">
                负责人：{activeReqDetail.ownerDisplayName} · 更新时间：
                {formatBeijingDateTime(activeReqDetail.updatedAt)}
              </div>
            </div>

            {canWrite ? (
              <form onSubmit={handleUpdateRequestSubmit} className="space-y-3">
                {updFormError ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
                  >
                    {updFormError}
                  </div>
                ) : null}

                {/* 受控 6 态流转 */}
                <div className="rounded-xl border border-warm-border bg-white p-3 space-y-2.5">
                  <div className="font-semibold text-pine">状态推进与下一步计划</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="font-medium text-ink">变更为目标状态（可选）</span>
                      <select
                        value={updStatus}
                        onChange={(e) => setUpdStatus(e.target.value as ServiceRequestStatus | '')}
                        className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      >
                        <option value="">
                          保持当前状态（{SERVICE_REQUEST_STATUS_LABELS[activeReqDetail.status]}）
                        </option>
                        {allowedNextStatuses.map((st) => (
                          <option key={st} value={st}>
                            {SERVICE_REQUEST_STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-ink">
                        状态变更原因
                        {reasonRequiredForNext ? (
                          <span className="text-status-overdue"> *（必填）</span>
                        ) : (
                          '（选填）'
                        )}
                      </span>
                      <input
                        type="text"
                        required={reasonRequiredForNext}
                        value={updReason}
                        onChange={(e) => setUpdReason(e.target.value)}
                        placeholder={
                          reasonRequiredForNext
                            ? '挂起、转办、关闭或重新打开须填写明确原因'
                            : '填写本次推进说明'
                        }
                        className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="block space-y-1">
                      <span className="font-medium text-ink">下一步计划</span>
                      <input
                        type="text"
                        value={updNextPlan}
                        onChange={(e) => setUpdNextPlan(e.target.value)}
                        className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-ink">下次跟进日期</span>
                      <input
                        type="date"
                        value={updNextDate}
                        onChange={(e) => setUpdNextDate(e.target.value)}
                        className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-medium text-ink">新增跟进纪要（写入跟进日志）</span>
                    <input
                      type="text"
                      value={updFollowUpNote}
                      onChange={(e) => setUpdFollowUpNote(e.target.value)}
                      placeholder="例如：已与园区经发局沟通，约定周五现场对接"
                      className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                    />
                  </label>
                </div>

                {/* 物理独立分区 A：内部备注 */}
                <div className="rounded-xl border border-amber-300/70 bg-amber-50/45 p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                    内部备注区（仅商会内部留存，绝不对外部企业公开）
                  </div>
                  <textarea
                    rows={2}
                    value={updInternalRemark}
                    onChange={(e) => setUpdInternalRemark(e.target.value)}
                    placeholder="填写仅供商会内部参考的研判、协调口径等"
                    className="w-full rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-xs text-ink"
                  />
                </div>

                {/* 物理独立分区 B：对外公开回复与企业 1–5 星满意度评价 */}
                <div className="rounded-xl border border-emerald-300/70 bg-emerald-50/40 p-3 space-y-2.5">
                  <div className="flex items-center gap-1.5 font-semibold text-pine">
                    <Handshake className="w-3.5 h-3.5 text-status-paid" aria-hidden="true" />
                    对外公开回复与企业反馈评价区（物理独立于内部备注）
                  </div>
                  <label className="block space-y-1">
                    <span className="font-medium text-ink">对外公开回复</span>
                    <textarea
                      rows={2}
                      value={updPublicReply}
                      onChange={(e) => setUpdPublicReply(e.target.value)}
                      placeholder="填写面向来访企业/部门的正式回复内容"
                      className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                    />
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <label className="block space-y-1">
                      <span className="font-medium text-ink">企业满意度评分（1–5 星）</span>
                      <select
                        value={updRating}
                        onChange={(e) => setUpdRating(e.target.value)}
                        className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      >
                        <option value="">暂未评价</option>
                        <option value="5">5 星（非常满意）</option>
                        <option value="4">4 星（满意）</option>
                        <option value="3">3 星（一般）</option>
                        <option value="2">2 星（需改进）</option>
                        <option value="1">1 星（不满意）</option>
                      </select>
                    </label>
                    <label className="sm:col-span-2 block space-y-1">
                      <span className="font-medium text-ink">企业反馈意见</span>
                      <input
                        type="text"
                        value={updFeedbackComment}
                        onChange={(e) => setUpdFeedbackComment(e.target.value)}
                        placeholder="记录企业对本次服务的反馈建议"
                        className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      />
                    </label>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveRequestId(null)}
                    className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
                  >
                    关闭
                  </button>
                  <button
                    type="submit"
                    disabled={updateRequestMutation.isPending}
                    className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
                  >
                    {updateRequestMutation.isPending ? '保存中...' : '保存流转与记录'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-2.5">
                <div className="rounded-xl border border-amber-200 bg-amber-50/45 p-3">
                  <div className="font-semibold text-amber-900">内部备注（仅内部留存）</div>
                  <div className="mt-1 text-ink break-words">
                    {activeReqDetail.internalRemark ?? '暂无'}
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-1">
                  <div className="font-semibold text-pine">对外公开回复与企业评价</div>
                  <div className="text-ink break-words">
                    对外回复：{activeReqDetail.publicReply ?? '暂无'}
                  </div>
                  <div className="text-ink-muted break-words">
                    企业评价：
                    {activeReqDetail.feedbackRating
                      ? `${activeReqDetail.feedbackRating} 星`
                      : '暂未评分'}
                    {activeReqDetail.feedbackComment ? ` · ${activeReqDetail.feedbackComment}` : ''}
                  </div>
                </div>
              </div>
            )}

            {/* 倒序流转与跟进日志 */}
            <div className="space-y-2 pt-2 border-t border-warm-border">
              <div className="font-semibold text-pine">
                流转与跟进日志（{activeReqDetail.logs.length} 条，按时间倒序）
              </div>
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {activeReqDetail.logs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-lg border border-warm-border bg-warm-paper/40 px-3 py-2 space-y-0.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-pine">
                        {SERVICE_REQUEST_LOG_ACTION_LABELS[log.actionType]}
                      </span>
                      <span className="text-[11px] text-ink-muted">
                        {log.operatorDisplayName} · {formatBeijingDateTime(log.createdAt)}
                      </span>
                    </div>
                    <div className="text-ink break-words">{log.note}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </ModalDialog>

      {/* ================================================================== */}
      {/* 弹窗 5：登记多企业去重服务成果 */}
      {/* ================================================================== */}
      <ModalDialog
        open={outcomeModalOpen}
        onOpenChange={setOutcomeModalOpen}
        title="登记服务成果"
        description="支持关联 1 至多家会员/非会员/政府对象；未知金额请留空（存 NULL，绝不填 0），填写金额时必须注明口径说明。"
        size="lg"
      >
        <form onSubmit={handleCreateOutcomeSubmit} className="space-y-3 text-xs">
          {outcomeFormError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {outcomeFormError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              成果标题 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="text"
              required
              value={outcomeTitle}
              onChange={(e) => setOutcomeTitle(e.target.value)}
              placeholder="如 促成两家会员企业获得银行专项授信 50 万元"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                成果日期 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="date"
                required
                value={outcomeDate}
                onChange={(e) => setOutcomeDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">成果类别</span>
              <select
                value={outcomeCategory}
                onChange={(e) => setOutcomeCategory(e.target.value as ServiceOutcomeCategory)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {SERVICE_OUTCOME_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {SERVICE_OUTCOME_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">关联来源诉求（可选）</span>
              <select
                value={outcomeRequestId}
                onChange={(e) => setOutcomeRequestId(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                <option value="">不关联特定诉求</option>
                {(requestsQuery.data?.items ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              成果概述 <span className="text-status-overdue">*</span>
            </span>
            <textarea
              required
              rows={2}
              value={outcomeSummary}
              onChange={(e) => setOutcomeSummary(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          {/* 金额与口径联动 */}
          <div className="rounded-xl border border-warm-border bg-warm-paper/45 p-3 space-y-2">
            <div className="font-medium text-pine">
              涉及金额（元，可选；未知金额请留空，系统存 NULL 绝不填 0）
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-ink-muted">金额（人民币元）</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={outcomeAmountYuan}
                  onChange={(e) => setOutcomeAmountYuan(e.target.value)}
                  placeholder="留空表示未知/无涉及金额"
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-ink-muted">
                  金额口径说明
                  {outcomeAmountYuan.trim() ? (
                    <span className="text-status-overdue"> *（填金额时必填）</span>
                  ) : null}
                </span>
                <input
                  type="text"
                  required={outcomeAmountYuan.trim().length > 0}
                  value={outcomeAmountBasis}
                  onChange={(e) => setOutcomeAmountBasis(e.target.value)}
                  placeholder="如 银行正式授信合同额 / 意向签约额"
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            </div>
          </div>

          {/* 动态多企业关联对象 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ink">
                关联企业/政府对象（至少 1 家，多企业成果在全局汇总自动去重）
              </span>
              <button
                type="button"
                onClick={() =>
                  setOutcomeParties((prev) => [
                    ...prev,
                    {
                      clientKey: `p-${Date.now()}-${prev.length}`,
                      partyType: 'MEMBER',
                      memberId: '',
                      externalPartyName: '',
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper"
              >
                <Plus className="w-3 h-3" aria-hidden="true" />
                追加关联对象
              </button>
            </div>

            <div className="space-y-2">
              {outcomeParties.map((party, idx) => (
                <div
                  key={party.clientKey}
                  className="rounded-lg border border-warm-border bg-white p-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
                >
                  <label className="sm:col-span-4 block space-y-1">
                    <span className="text-[11px] text-ink-muted">对象类别</span>
                    <select
                      value={party.partyType}
                      onChange={(e) => {
                        const nextType = e.target.value as ServicePartyType;
                        setOutcomeParties((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  partyType: nextType,
                                  memberId: '',
                                  externalPartyName: '',
                                }
                              : item,
                          ),
                        );
                      }}
                      className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                    >
                      {SERVICE_PARTY_TYPES.map((pt) => (
                        <option key={pt} value={pt}>
                          {SERVICE_PARTY_TYPE_LABELS[pt]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="sm:col-span-7">
                    {party.partyType === 'MEMBER' ? (
                      <label className="block space-y-1">
                        <span className="text-[11px] text-ink-muted">选择会员</span>
                        <select
                          value={party.memberId}
                          onChange={(e) =>
                            setOutcomeParties((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, memberId: e.target.value } : item,
                              ),
                            )
                          }
                          className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                        >
                          <option value="">请选择会员档案</option>
                          {memberOptions.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.personName} — {m.primaryOrgName}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label className="block space-y-1">
                        <span className="text-[11px] text-ink-muted">单位或部门名称</span>
                        <input
                          type="text"
                          value={party.externalPartyName}
                          onChange={(e) =>
                            setOutcomeParties((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, externalPartyName: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder="请输入单位或政府部门全称"
                          className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                        />
                      </label>
                    )}
                  </div>

                  <div className="sm:col-span-1 flex justify-end">
                    {outcomeParties.length > 1 ? (
                      <button
                        type="button"
                        aria-label="移除该关联对象"
                        onClick={() =>
                          setOutcomeParties((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="rounded-lg border border-status-overdue/30 p-1.5 text-status-overdue hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">内部备注（选填）</span>
            <input
              type="text"
              value={outcomeInternalRemark}
              onChange={(e) => setOutcomeInternalRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setOutcomeModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createOutcomeMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createOutcomeMutation.isPending ? '保存中...' : '确认登记成果'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}
