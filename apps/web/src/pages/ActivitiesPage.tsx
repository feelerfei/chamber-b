import {
  ACTIVITY_STATUS_LABELS,
  ACTIVITY_STATUSES,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  PUBLICITY_CHANNEL_LABELS,
  PUBLICITY_CHANNEL_TYPES,
  SPONSORSHIP_STATUS_LABELS,
  SPONSORSHIP_STATUSES,
  SPONSORSHIP_TYPE_LABELS,
  SPONSORSHIP_TYPES,
  type ActivityListItemDto,
  type ActivityStatus,
  type FinanceSponsorshipDto,
  type FinanceSponsorshipListResponseData,
  type FullSponsorshipDto,
  type PaymentMethod,
  type PublicityChannelType,
  type SponsorshipListResponseData,
  type SponsorshipStatus,
  type SponsorshipType,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  CalendarDays,
  CheckCircle2,
  Coins,
  ExternalLink,
  Gift,
  Megaphone,
  Pencil,
  Plus,
  Search,
  Users,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import {
  getActivityStatusBadgeClass,
  getSponsorshipStatusBadgeClass,
  isSafeExternalHttpUrl,
  normalizeSafeExternalUrl,
  parsePositiveYuanToFen,
  resolveActivitiesPageView,
  type ActivitiesPageTab,
} from '../lib/activities-ui';
import {
  activitiesApi,
  ApiClientError,
  configApi,
  membersApi,
  organizationsApi,
  publicitiesApi,
  sponsorshipsApi,
} from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import { formatFenToYuan, getShanghaiTodayIsoDate } from '../lib/format';

function isFinanceSponsorshipList(
  data: SponsorshipListResponseData | FinanceSponsorshipListResponseData | undefined,
): data is FinanceSponsorshipListResponseData {
  return Boolean(data && 'cashSummary' in data);
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ActivitiesPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const view = useMemo(
    () => resolveActivitiesPageView(user?.permissions ?? []),
    [user?.permissions],
  );

  const [selectedTab, setSelectedTab] = useState<ActivitiesPageTab>('ACTIVITIES');
  const activeTab: ActivitiesPageTab = view.isFinanceTrimmedView ? 'SPONSORSHIPS' : selectedTab;

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // 活动筛选
  const [actYear, setActYear] = useState<string>('');
  const [actType, setActType] = useState<string>('');
  const [actStatus, setActStatus] = useState<ActivityStatus | ''>('');
  const [actKeyword, setActKeyword] = useState<string>('');
  const [actPage, setActPage] = useState(1);

  // 赞助筛选
  const [spYear, setSpYear] = useState<string>('');
  const [spType, setSpType] = useState<SponsorshipType | ''>('');
  const [spStatus, setSpStatus] = useState<SponsorshipStatus | ''>('');
  const [spKeyword, setSpKeyword] = useState<string>('');
  const [spPage, setSpPage] = useState(1);

  // 宣传筛选
  const [pubYear, setPubYear] = useState<string>('');
  const [pubChannel, setPubChannel] = useState<PublicityChannelType | ''>('');
  const [pubKeyword, setPubKeyword] = useState<string>('');
  const [pubPage, setPubPage] = useState(1);

  // 新建/编辑活动弹窗
  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [editingActivity, setEditingActivity] = useState<ActivityListItemDto | null>(null);
  const [formActTitle, setFormActTitle] = useState('');
  const [formActType, setFormActType] = useState('');
  const [formActStartDate, setFormActStartDate] = useState('');
  const [formActEndDate, setFormActEndDate] = useState('');
  const [formActLocation, setFormActLocation] = useState('');
  const [formActHostOrg, setFormActHostOrg] = useState('');
  const [formActStatus, setFormActStatus] = useState<ActivityStatus>('PLANNED');
  const [formActSummary, setFormActSummary] = useState('');
  const [formActError, setFormActError] = useState<string | null>(null);

  // 登记赞助弹窗
  const [spModalOpen, setSpModalOpen] = useState(false);
  const [formSpType, setFormSpType] = useState<SponsorshipType>('CASH');
  const [formSpActivityId, setFormSpActivityId] = useState('');
  const [formSpOrgQuery, setFormSpOrgQuery] = useState('');
  const [formSpOrgId, setFormSpOrgId] = useState('');
  const [formSpOrgLabel, setFormSpOrgLabel] = useState('');
  const [formSpExternalOrg, setFormSpExternalOrg] = useState('');
  const [formSpMemberQuery, setFormSpMemberQuery] = useState('');
  const [formSpMemberId, setFormSpMemberId] = useState('');
  const [formSpMemberLabel, setFormSpMemberLabel] = useState('');
  const [formSpCashYuan, setFormSpCashYuan] = useState('');
  const [formSpItemDesc, setFormSpItemDesc] = useState('');
  const [formSpItemQty, setFormSpItemQty] = useState('');
  const [formSpEstYuan, setFormSpEstYuan] = useState('');
  const [formSpStatus, setFormSpStatus] = useState<'PLEDGED' | 'RECEIVED'>('PLEDGED');
  const [formSpReceivedAt, setFormSpReceivedAt] = useState('');
  const [formSpPaymentMethod, setFormSpPaymentMethod] = useState<PaymentMethod>('BANK_TRANSFER');
  const [formSpVoucherNo, setFormSpVoucherNo] = useState('');
  const [formSpPayerName, setFormSpPayerName] = useState('');
  const [formSpInternalRemark, setFormSpInternalRemark] = useState('');
  const [formSpError, setFormSpError] = useState<string | null>(null);

  // 确认资金赞助到账弹窗（支持财务 & 理事长/秘书长）
  const [confirmTarget, setConfirmTarget] = useState<{
    id: string;
    sponsorOrgName: string;
    cashAmountFen: number;
    idempotencyKey: string;
  } | null>(null);
  const [confirmReceivedAt, setConfirmReceivedAt] = useState('');
  const [confirmMethod, setConfirmMethod] = useState<PaymentMethod>('BANK_TRANSFER');
  const [confirmVoucherNo, setConfirmVoucherNo] = useState('');
  const [confirmPayerName, setConfirmPayerName] = useState('');
  const [confirmError, setConfirmError] = useState<string | null>(null);

  // 作废赞助弹窗（仅 activities:write）
  const [voidTarget, setVoidTarget] = useState<FullSponsorshipDto | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState<string | null>(null);

  // 登记宣传报道弹窗
  const [pubModalOpen, setPubModalOpen] = useState(false);
  const [formPubActivityId, setFormPubActivityId] = useState('');
  const [formPubChannel, setFormPubChannel] = useState<PublicityChannelType>('WECHAT_OFFICIAL');
  const [formPubTitle, setFormPubTitle] = useState('');
  const [formPubPublishedAt, setFormPubPublishedAt] = useState('');
  const [formPubPlatform, setFormPubPlatform] = useState('');
  const [formPubUrl, setFormPubUrl] = useState('');
  const [formPubRemark, setFormPubRemark] = useState('');
  const [formPubError, setFormPubError] = useState<string | null>(null);

  // 仅完整视图请求活动类型字典与活动列表，财务视图严禁调用无权端点
  const dictQuery = useQuery({
    queryKey: ['config-dictionaries'],
    queryFn: () => configApi.getDictionaries(),
    enabled: !view.isFinanceTrimmedView,
  });

  const activitiesQuery = useQuery({
    queryKey: ['activities-list', actPage, actYear, actType, actStatus, actKeyword],
    queryFn: () =>
      activitiesApi.list({
        page: actPage,
        pageSize: 20,
        year: /^\d{4}$/.test(actYear.trim()) ? Number(actYear.trim()) : undefined,
        activityTypeCode: actType || undefined,
        status: actStatus || undefined,
        keyword: actKeyword.trim() || undefined,
      }),
    enabled: !view.isFinanceTrimmedView && activeTab === 'ACTIVITIES',
  });

  const activityOptionsQuery = useQuery({
    queryKey: ['activities-select-options'],
    queryFn: () => activitiesApi.list({ page: 1, pageSize: 100 }),
    enabled: !view.isFinanceTrimmedView && (spModalOpen || pubModalOpen),
  });

  const orgOptionsQuery = useQuery({
    queryKey: ['sponsorship-org-suggest', formSpOrgQuery.trim()],
    queryFn: () => organizationsApi.list({ q: formSpOrgQuery.trim(), page: 1, pageSize: 6 }),
    enabled: !view.isFinanceTrimmedView && spModalOpen && formSpOrgQuery.trim().length >= 1,
  });

  const memberOptionsQuery = useQuery({
    queryKey: ['sponsorship-member-suggest', formSpMemberQuery.trim()],
    queryFn: () => membersApi.list({ q: formSpMemberQuery.trim(), page: 1, pageSize: 6 }),
    enabled: !view.isFinanceTrimmedView && spModalOpen && formSpMemberQuery.trim().length >= 1,
  });

  const sponsorshipsQuery = useQuery({
    queryKey: ['sponsorships-list', view.isFinanceTrimmedView, spPage, spYear, spType, spStatus, spKeyword],
    queryFn: () =>
      sponsorshipsApi.list({
        page: spPage,
        pageSize: 20,
        year: /^\d{4}$/.test(spYear.trim()) ? Number(spYear.trim()) : undefined,
        sponsorshipType: view.isFinanceTrimmedView ? undefined : spType || undefined,
        status: spStatus || undefined,
        keyword: spKeyword.trim() || undefined,
      }),
    enabled: activeTab === 'SPONSORSHIPS' && view.mode !== 'NONE',
  });

  const publicitiesQuery = useQuery({
    queryKey: ['publicities-list', pubPage, pubYear, pubChannel, pubKeyword],
    queryFn: () =>
      publicitiesApi.list({
        page: pubPage,
        pageSize: 20,
        year: /^\d{4}$/.test(pubYear.trim()) ? Number(pubYear.trim()) : undefined,
        channelType: pubChannel || undefined,
        keyword: pubKeyword.trim() || undefined,
      }),
    enabled: !view.isFinanceTrimmedView && activeTab === 'PUBLICITIES',
  });

  const activeActivityTypes = (dictQuery.data?.activityTypes ?? []).filter((d) => d.isActive);

  const saveActivityMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        title: formActTitle.trim(),
        activityTypeCode: formActType,
        startDate: formActStartDate,
        endDate: formActEndDate || null,
        location: formActLocation.trim() || null,
        hostOrg: formActHostOrg.trim() || null,
        status: formActStatus,
        summary: formActSummary.trim() || null,
      };
      if (editingActivity) {
        return activitiesApi.update(editingActivity.id, payload);
      }
      return activitiesApi.create(payload);
    },
    onSuccess: async (saved) => {
      setActivityModalOpen(false);
      setBannerError(null);
      setBannerSuccess(
        editingActivity ? `已更新活动「${saved.title}」` : `已新建活动「${saved.title}」`,
      );
      await queryClient.invalidateQueries({ queryKey: ['activities-list'] });
      await queryClient.invalidateQueries({ queryKey: ['activities-select-options'] });
    },
    onError: (err) => {
      setFormActError(err instanceof ApiClientError ? err.message : '保存活动失败');
    },
  });

  const createSponsorshipMutation = useMutation({
    mutationFn: sponsorshipsApi.create,
    onSuccess: async () => {
      setSpModalOpen(false);
      setBannerError(null);
      setBannerSuccess('已登记企业赞助记录并写入审计日志');
      await queryClient.invalidateQueries({ queryKey: ['sponsorships-list'] });
      await queryClient.invalidateQueries({ queryKey: ['activities-list'] });
    },
    onError: (err) => {
      setFormSpError(err instanceof ApiClientError ? err.message : '登记赞助失败');
    },
  });

  const confirmReceiptMutation = useMutation({
    mutationFn: (args: {
      id: string;
      idempotencyKey: string;
      receivedAt: string;
      paymentMethod: PaymentMethod;
      voucherNo: string | null;
      payerName: string | null;
    }) =>
      sponsorshipsApi.confirmReceipt(
        args.id,
        {
          receivedAt: args.receivedAt,
          paymentMethod: args.paymentMethod,
          voucherNo: args.voucherNo,
          payerName: args.payerName,
        },
        args.idempotencyKey,
      ),
    onSuccess: async () => {
      setConfirmTarget(null);
      setBannerError(null);
      setBannerSuccess('已确认资金赞助到账（幂等校验通过，与会费台账独立核算）');
      await queryClient.invalidateQueries({ queryKey: ['sponsorships-list'] });
      await queryClient.invalidateQueries({ queryKey: ['activities-list'] });
    },
    onError: (err) => {
      setConfirmError(err instanceof ApiClientError ? err.message : '确认到账失败');
    },
  });

  const voidSponsorshipMutation = useMutation({
    mutationFn: (args: { id: string; voidReason: string }) =>
      sponsorshipsApi.void(args.id, { voidReason: args.voidReason }),
    onSuccess: async () => {
      setVoidTarget(null);
      setVoidReason('');
      setBannerError(null);
      setBannerSuccess('已作废该赞助记录（保留历史痕迹并从有效汇总排除）');
      await queryClient.invalidateQueries({ queryKey: ['sponsorships-list'] });
      await queryClient.invalidateQueries({ queryKey: ['activities-list'] });
    },
    onError: (err) => {
      setVoidError(err instanceof ApiClientError ? err.message : '作废赞助失败');
    },
  });

  const createPublicityMutation = useMutation({
    mutationFn: publicitiesApi.create,
    onSuccess: async () => {
      setPubModalOpen(false);
      setBannerError(null);
      setBannerSuccess('已登记宣传报道/对外报送记录');
      await queryClient.invalidateQueries({ queryKey: ['publicities-list'] });
      await queryClient.invalidateQueries({ queryKey: ['activities-list'] });
    },
    onError: (err) => {
      setFormPubError(err instanceof ApiClientError ? err.message : '登记宣传报道失败');
    },
  });

  const openCreateActivity = () => {
    setEditingActivity(null);
    setFormActTitle('');
    setFormActType(activeActivityTypes[0]?.code ?? 'GENERAL_ASSEMBLY');
    setFormActStartDate(getShanghaiTodayIsoDate());
    setFormActEndDate('');
    setFormActLocation('');
    setFormActHostOrg('天津市宁夏商会');
    setFormActStatus('PLANNED');
    setFormActSummary('');
    setFormActError(null);
    setActivityModalOpen(true);
  };

  const openEditActivity = (item: ActivityListItemDto) => {
    setEditingActivity(item);
    setFormActTitle(item.title);
    setFormActType(item.activityTypeCode);
    setFormActStartDate(item.startDate);
    setFormActEndDate(item.endDate ?? '');
    setFormActLocation(item.location ?? '');
    setFormActHostOrg(item.hostOrg ?? '');
    setFormActStatus(item.status);
    setFormActSummary(item.summary ?? '');
    setFormActError(null);
    setActivityModalOpen(true);
  };

  const openCreateSponsorship = () => {
    setFormSpType('CASH');
    setFormSpActivityId('');
    setFormSpOrgQuery('');
    setFormSpOrgId('');
    setFormSpOrgLabel('');
    setFormSpExternalOrg('');
    setFormSpMemberQuery('');
    setFormSpMemberId('');
    setFormSpMemberLabel('');
    setFormSpCashYuan('');
    setFormSpItemDesc('');
    setFormSpItemQty('');
    setFormSpEstYuan('');
    setFormSpStatus('PLEDGED');
    setFormSpReceivedAt(getShanghaiTodayIsoDate());
    setFormSpPaymentMethod('BANK_TRANSFER');
    setFormSpVoucherNo('');
    setFormSpPayerName('');
    setFormSpInternalRemark('');
    setFormSpError(null);
    setSpModalOpen(true);
  };

  const openConfirmReceipt = (target: {
    id: string;
    sponsorOrgName: string;
    cashAmountFen: number;
  }) => {
    setConfirmTarget({
      ...target,
      idempotencyKey: generateIdempotencyKey(),
    });
    setConfirmReceivedAt(getShanghaiTodayIsoDate());
    setConfirmMethod('BANK_TRANSFER');
    setConfirmVoucherNo('');
    setConfirmPayerName('');
    setConfirmError(null);
  };

  const openCreatePublicity = () => {
    setFormPubActivityId('');
    setFormPubChannel('WECHAT_OFFICIAL');
    setFormPubTitle('');
    setFormPubPublishedAt(getShanghaiTodayIsoDate());
    setFormPubPlatform('');
    setFormPubUrl('');
    setFormPubRemark('');
    setFormPubError(null);
    setPubModalOpen(true);
  };

  const handleActivitySubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormActError(null);
    if (!formActTitle.trim()) {
      setFormActError('请填写活动标题');
      return;
    }
    if (!formActType) {
      setFormActError('请选择活动类型');
      return;
    }
    if (!formActStartDate) {
      setFormActError('请选择开始日期');
      return;
    }
    if (formActEndDate && formActEndDate < formActStartDate) {
      setFormActError('结束日期不能早于开始日期');
      return;
    }
    saveActivityMutation.mutate();
  };

  const handleSponsorshipSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormSpError(null);

    if (!formSpOrgId && !formSpExternalOrg.trim()) {
      setFormSpError('请选择会员单位或填写外部赞助单位名称');
      return;
    }

    if (formSpType === 'CASH') {
      const cashFen = parsePositiveYuanToFen(formSpCashYuan);
      if (cashFen === null) {
        setFormSpError('资金赞助金额须为大于 0 的数字（最多保留两位小数）');
        return;
      }
      if (formSpStatus === 'RECEIVED' && !formSpReceivedAt) {
        setFormSpError('已到账资金赞助必须填写到账日期');
        return;
      }
      if (formSpStatus === 'RECEIVED' && formSpReceivedAt > getShanghaiTodayIsoDate()) {
        setFormSpError('到账日期不能晚于今天');
        return;
      }
      createSponsorshipMutation.mutate({
        activityId: formSpActivityId || null,
        organizationId: formSpOrgId || null,
        externalSponsorName: formSpOrgId ? null : formSpExternalOrg.trim(),
        memberId: formSpMemberId || null,
        sponsorshipType: 'CASH',
        cashAmountFen: cashFen,
        status: formSpStatus,
        receivedAt: formSpStatus === 'RECEIVED' ? formSpReceivedAt : null,
        paymentMethod: formSpStatus === 'RECEIVED' ? formSpPaymentMethod : null,
        voucherNo: formSpStatus === 'RECEIVED' ? formSpVoucherNo.trim() || null : null,
        payerName: formSpStatus === 'RECEIVED' ? formSpPayerName.trim() || null : null,
        internalRemark: formSpInternalRemark.trim() || null,
      });
    } else {
      if (!formSpItemDesc.trim()) {
        setFormSpError('实物赞助必须填写物品说明');
        return;
      }
      if (!formSpItemQty.trim()) {
        setFormSpError('实物赞助必须填写数量规格');
        return;
      }
      let estFen: number | null = null;
      if (formSpEstYuan.trim().length > 0) {
        estFen = parsePositiveYuanToFen(formSpEstYuan);
        if (estFen === null) {
          setFormSpError('实物参考估值若填写须大于 0（未知估值请直接留空，严禁填 0）');
          return;
        }
      }
      if (
        formSpStatus === 'RECEIVED' &&
        formSpReceivedAt &&
        formSpReceivedAt > getShanghaiTodayIsoDate()
      ) {
        setFormSpError('到账日期不能晚于今天');
        return;
      }
      createSponsorshipMutation.mutate({
        activityId: formSpActivityId || null,
        organizationId: formSpOrgId || null,
        externalSponsorName: formSpOrgId ? null : formSpExternalOrg.trim(),
        memberId: formSpMemberId || null,
        sponsorshipType: 'IN_KIND',
        itemDescription: formSpItemDesc.trim(),
        itemQuantity: formSpItemQty.trim(),
        estimatedValueFen: estFen,
        status: formSpStatus,
        receivedAt: formSpStatus === 'RECEIVED' ? formSpReceivedAt || null : null,
        internalRemark: formSpInternalRemark.trim() || null,
      });
    }
  };

  const handleConfirmReceiptSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!confirmTarget) return;
    setConfirmError(null);
    if (!confirmReceivedAt) {
      setConfirmError('请填写到账日期');
      return;
    }
    if (confirmReceivedAt > getShanghaiTodayIsoDate()) {
      setConfirmError('到账日期不能晚于今天');
      return;
    }
    confirmReceiptMutation.mutate({
      id: confirmTarget.id,
      idempotencyKey: confirmTarget.idempotencyKey,
      receivedAt: confirmReceivedAt,
      paymentMethod: confirmMethod,
      voucherNo: confirmVoucherNo.trim() || null,
      payerName: confirmPayerName.trim() || null,
    });
  };

  const handleVoidSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    setVoidError(null);
    if (!voidReason.trim()) {
      setVoidError('请填写作废原因');
      return;
    }
    voidSponsorshipMutation.mutate({ id: voidTarget.id, voidReason: voidReason.trim() });
  };

  const handlePublicitySubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormPubError(null);
    if (!formPubTitle.trim()) {
      setFormPubError('请填写宣传报道标题');
      return;
    }
    if (!formPubPlatform.trim()) {
      setFormPubError('请填写发布平台或报送接收单位');
      return;
    }
    if (!formPubPublishedAt) {
      setFormPubError('请选择发布/报送日期');
      return;
    }
    if (formPubUrl.trim().length > 0 && !isSafeExternalHttpUrl(formPubUrl)) {
      setFormPubError('外链地址仅支持 http:// 或 https:// 开头，已拦截非法协议链接');
      return;
    }
    createPublicityMutation.mutate({
      activityId: formPubActivityId || null,
      channelType: formPubChannel,
      title: formPubTitle.trim(),
      publishedAt: formPubPublishedAt,
      platformName: formPubPlatform.trim(),
      externalUrl: formPubUrl.trim() || null,
      remark: formPubRemark.trim() || null,
    });
  };

  const renderFinanceSponsorshipsView = (data: FinanceSponsorshipListResponseData | undefined) => (
    <div className="space-y-4" data-testid="finance-sponsorships-view">
      <div className="rounded-xl border border-bronze/35 bg-bronze-soft/50 px-4 py-3 text-xs text-pine leading-relaxed">
        <strong>财务资金赞助核对视图（DEC-28）：</strong>
        仅展示企业资金赞助金额与到账核对信息，与年度会费完全独立汇总；不展示会员姓名、手机号、内部备注与实物细节；如需作废请联系理事长或秘书长。
      </div>

      {data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
            <div className="text-[11px] text-ink-muted">有效资金赞助合计</div>
            <div className="mt-1 text-base sm:text-lg font-semibold text-pine">
              {formatFenToYuan(data.cashSummary.cashTotalActiveFen)}
            </div>
          </div>
          <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
            <div className="text-[11px] text-ink-muted">已到账资金</div>
            <div className="mt-1 text-base sm:text-lg font-semibold text-status-paid">
              {formatFenToYuan(data.cashSummary.cashReceivedFen)}
            </div>
          </div>
          <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
            <div className="text-[11px] text-ink-muted">已承诺待到账</div>
            <div className="mt-1 text-base sm:text-lg font-semibold text-status-deferred">
              {formatFenToYuan(data.cashSummary.cashPledgedFen)}
            </div>
          </div>
          <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
            <div className="text-[11px] text-ink-muted">有效赞助单位数</div>
            <div className="mt-1 text-base sm:text-lg font-semibold text-ink">
              {data.cashSummary.cashSponsorOrgCount} 家
            </div>
          </div>
        </div>
      ) : null}

      {/* 财务筛选栏 */}
      <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <input
          type="text"
          inputMode="numeric"
          placeholder="年度（如 2026）"
          value={spYear}
          onChange={(e) => {
            setSpYear(e.target.value);
            setSpPage(1);
          }}
          className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
        />
        <select
          value={spStatus}
          onChange={(e) => {
            setSpStatus(e.target.value as SponsorshipStatus | '');
            setSpPage(1);
          }}
          className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
        >
          <option value="">全部状态</option>
          {SPONSORSHIP_STATUSES.map((st) => (
            <option key={st} value={st}>
              {SPONSORSHIP_STATUS_LABELS[st]}
            </option>
          ))}
        </select>
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="text"
            placeholder="搜索赞助单位 / 活动 / 凭证号"
            value={spKeyword}
            onChange={(e) => {
              setSpKeyword(e.target.value);
              setSpPage(1);
            }}
            className="w-full rounded-lg border border-warm-border bg-white pl-8 pr-3 py-2 text-xs text-ink"
          />
        </div>
      </div>

      {sponsorshipsQuery.isPending ? (
        <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
          正在加载资金赞助台账...
        </div>
      ) : sponsorshipsQuery.isError ? (
        <div className="rounded-xl border border-status-overdue/30 bg-red-50 p-4 text-xs text-status-overdue">
          加载失败：
          {sponsorshipsQuery.error instanceof Error ? sponsorshipsQuery.error.message : '未知错误'}
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-xs text-ink-muted">
          暂无匹配的资金赞助记录。
        </div>
      ) : (
        <div className="space-y-2.5">
          {data.items.map((item: FinanceSponsorshipDto) => (
            <div
              key={item.id}
              data-testid={`finance-sponsorship-card-${item.id}`}
              className="rounded-xl border border-warm-border bg-warm-card p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-pine break-words">{item.sponsorOrgName}</span>
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${getSponsorshipStatusBadgeClass(item.status)}`}
                  >
                    {SPONSORSHIP_STATUS_LABELS[item.status]}
                  </span>
                  <span className="font-semibold text-ink">
                    {formatFenToYuan(item.cashAmountFen)}
                  </span>
                </div>
                <div className="text-[11px] text-ink-muted break-words">
                  关联活动：{item.activityTitle ?? '未绑定专项活动'}
                  {item.receivedAt ? ` · 到账日：${item.receivedAt}` : ''}
                  {item.paymentMethod
                    ? ` · 方式：${PAYMENT_METHOD_LABELS[item.paymentMethod]}`
                    : ''}
                  {item.voucherNo ? ` · 凭证号：${item.voucherNo}` : ''}
                  {item.payerName ? ` · 付款人：${item.payerName}` : ''}
                </div>
              </div>

              {item.status === 'PLEDGED' ? (
                <button
                  type="button"
                  onClick={() =>
                    openConfirmReceipt({
                      id: item.id,
                      sponsorOrgName: item.sponsorOrgName,
                      cashAmountFen: item.cashAmountFen,
                    })
                  }
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  确认到账
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderFullSponsorshipsTab = (data: SponsorshipListResponseData | undefined) => (
    <div className="space-y-4">
      <div className="rounded-xl border border-bronze/35 bg-bronze-soft/45 px-4 py-2.5 text-xs text-pine leading-relaxed">
        <strong>口径说明（DEC-28）：</strong>
        资金赞助与年度会费完全分开汇总（绝不计入会费应收/实收/收缴率）；实物赞助不抵扣会费，未知估值保持为空单独列示，绝不填 0。
      </div>

      {data ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-pine">
              <Coins className="w-4 h-4 text-bronze" aria-hidden="true" />
              资金赞助独立汇总（排除已作废）
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-warm-paper/60 p-2.5">
                <div className="text-[11px] text-ink-muted">有效资金总额</div>
                <div className="mt-0.5 font-semibold text-pine">
                  {formatFenToYuan(data.summary.cashTotalActiveFen)}
                </div>
              </div>
              <div className="rounded-lg bg-warm-paper/60 p-2.5">
                <div className="text-[11px] text-ink-muted">已到账</div>
                <div className="mt-0.5 font-semibold text-status-paid">
                  {formatFenToYuan(data.summary.cashReceivedFen)}
                </div>
              </div>
              <div className="rounded-lg bg-warm-paper/60 p-2.5">
                <div className="text-[11px] text-ink-muted">已承诺待到账</div>
                <div className="mt-0.5 font-semibold text-status-deferred">
                  {formatFenToYuan(data.summary.cashPledgedFen)}
                </div>
              </div>
              <div className="rounded-lg bg-warm-paper/60 p-2.5">
                <div className="text-[11px] text-ink-muted">资助单位（去重）</div>
                <div className="mt-0.5 font-semibold text-ink">
                  {data.summary.cashSponsorOrgCount} 家
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-pine">
              <Gift className="w-4 h-4 text-bronze" aria-hidden="true" />
              实物赞助独立汇总（不抵扣会费）
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-warm-paper/60 p-2.5">
                <div className="text-[11px] text-ink-muted">有效实物赞助</div>
                <div className="mt-0.5 font-semibold text-pine">
                  {data.summary.inKindCount} 项（已收讫 {data.summary.inKindReceivedCount}）
                </div>
              </div>
              <div className="rounded-lg bg-warm-paper/60 p-2.5">
                <div className="text-[11px] text-ink-muted">已知估值合计</div>
                <div className="mt-0.5 font-semibold text-ink">
                  {formatFenToYuan(data.summary.inKindKnownValueTotalFen)}（
                  {data.summary.inKindKnownValueCount} 项）
                </div>
              </div>
              <div className="rounded-lg bg-amber-50/70 border border-status-deferred/25 p-2.5 col-span-2">
                <div className="text-[11px] text-status-deferred">
                  未填估值实物：{data.summary.inKindUnknownValueCount} 项（单独列示，不以 ¥0.00
                  参与估值合计）
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 flex-1 text-xs">
          <input
            type="text"
            inputMode="numeric"
            placeholder="年度（如 2026）"
            value={spYear}
            onChange={(e) => {
              setSpYear(e.target.value);
              setSpPage(1);
            }}
            className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
          />
          <select
            value={spType}
            onChange={(e) => {
              setSpType(e.target.value as SponsorshipType | '');
              setSpPage(1);
            }}
            className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
          >
            <option value="">全部类型</option>
            {SPONSORSHIP_TYPES.map((t) => (
              <option key={t} value={t}>
                {SPONSORSHIP_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <select
            value={spStatus}
            onChange={(e) => {
              setSpStatus(e.target.value as SponsorshipStatus | '');
              setSpPage(1);
            }}
            className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
          >
            <option value="">全部状态</option>
            {SPONSORSHIP_STATUSES.map((st) => (
              <option key={st} value={st}>
                {SPONSORSHIP_STATUS_LABELS[st]}
              </option>
            ))}
          </select>
          <input
            type="text"
            placeholder="搜索单位 / 会员 / 物品 / 凭证号"
            value={spKeyword}
            onChange={(e) => {
              setSpKeyword(e.target.value);
              setSpPage(1);
            }}
            className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
          />
        </div>
        {view.canWriteActivities ? (
          <button
            type="button"
            onClick={openCreateSponsorship}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            登记赞助
          </button>
        ) : null}
      </div>

      {sponsorshipsQuery.isPending ? (
        <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
          正在加载企业赞助台账...
        </div>
      ) : sponsorshipsQuery.isError ? (
        <div className="rounded-xl border border-status-overdue/30 bg-red-50 p-4 text-xs text-status-overdue">
          加载赞助台账失败：
          {sponsorshipsQuery.error instanceof Error ? sponsorshipsQuery.error.message : '未知错误'}
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-xs text-ink-muted">
          暂无企业赞助记录。
        </div>
      ) : (
        <div className="space-y-2.5">
          {data.items.map((item) => (
            <div
              key={item.id}
              className="rounded-xl border border-warm-border bg-warm-card p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 text-xs"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-pine/10 px-2 py-0.5 text-[11px] font-medium text-pine">
                    {SPONSORSHIP_TYPE_LABELS[item.sponsorshipType]}
                  </span>
                  <span className="font-semibold text-ink break-words">{item.sponsorOrgName}</span>
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${getSponsorshipStatusBadgeClass(item.status)}`}
                  >
                    {SPONSORSHIP_STATUS_LABELS[item.status]}
                  </span>
                </div>

                {item.sponsorshipType === 'CASH' ? (
                  <div className="text-ink font-semibold">
                    资金金额：{formatFenToYuan(item.cashAmountFen)}
                  </div>
                ) : (
                  <div className="text-ink break-words">
                    实物内容：<span className="font-medium">{item.itemDescription}</span> ×{' '}
                    {item.itemQuantity} · 参考估值：
                    <span className="font-medium">
                      {item.estimatedValueFen !== null
                        ? formatFenToYuan(item.estimatedValueFen)
                        : '未估值（不填 0）'}
                    </span>
                  </div>
                )}

                <div className="text-[11px] text-ink-muted break-words">
                  {item.activityTitle ? (
                    <>
                      关联活动：
                      {item.activityId ? (
                        <Link
                          to={`/activities/${item.activityId}`}
                          className="text-pine font-medium hover:underline"
                        >
                          {item.activityTitle}
                        </Link>
                      ) : (
                        item.activityTitle
                      )}
                      {' · '}
                    </>
                  ) : null}
                  {item.memberName ? `关联会员：${item.memberName} · ` : ''}
                  {item.receivedAt ? `到账/收讫日：${item.receivedAt} · ` : ''}
                  {item.paymentMethod ? `方式：${PAYMENT_METHOD_LABELS[item.paymentMethod]} · ` : ''}
                  {item.voucherNo ? `凭证号：${item.voucherNo}` : ''}
                </div>

                {item.internalRemark ? (
                  <div className="text-[11px] text-ink-muted break-words">
                    内部备注：{item.internalRemark}
                  </div>
                ) : null}

                {item.status === 'VOIDED' && item.voidReason ? (
                  <div className="rounded-lg bg-red-50/80 border border-status-overdue/20 px-2.5 py-1.5 text-[11px] text-status-overdue break-words">
                    作废原因：{item.voidReason}
                    {item.voidedByDisplayName ? `（经办人：${item.voidedByDisplayName}）` : ''}
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {item.sponsorshipType === 'CASH' &&
                item.status === 'PLEDGED' &&
                view.canConfirmCashSponsorship &&
                item.cashAmountFen !== null ? (
                  <button
                    type="button"
                    onClick={() =>
                      openConfirmReceipt({
                        id: item.id,
                        sponsorOrgName: item.sponsorOrgName,
                        cashAmountFen: item.cashAmountFen!,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-pine px-2.5 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    确认到账
                  </button>
                ) : null}
                {item.status !== 'VOIDED' && view.canVoidSponsorship ? (
                  <button
                    type="button"
                    onClick={() => {
                      setVoidTarget(item);
                      setVoidReason('');
                      setVoidError(null);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-status-overdue/35 bg-red-50/70 px-2.5 py-1.5 text-xs font-medium text-status-overdue hover:bg-red-50"
                  >
                    <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                    作废
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <AppShell
      title={view.isFinanceTrimmedView ? '资金赞助核对' : '活动、赞助与宣传'}
      subtitle={
        view.isFinanceTrimmedView
          ? '核对企业资金赞助承诺与到账情况（与年度会费完全独立核算）'
          : '管理商会活动、本人/委派代表出席去重、资金/实物赞助与宣传报道'
      }
    >
      <div className="space-y-4">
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

        {view.isFinanceTrimmedView ? (
          renderFinanceSponsorshipsView(
            isFinanceSponsorshipList(sponsorshipsQuery.data) ? sponsorshipsQuery.data : undefined,
          )
        ) : (
          <>
            {/* 三页签切换 */}
            <div
              role="tablist"
              aria-label="活动与赞助模块标签"
              className="flex flex-wrap gap-2 rounded-xl border border-warm-border bg-warm-card p-2"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'ACTIVITIES'}
                onClick={() => setSelectedTab('ACTIVITIES')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                  activeTab === 'ACTIVITIES'
                    ? 'bg-pine text-white'
                    : 'text-ink hover:bg-warm-paper'
                }`}
              >
                <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
                活动管理
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'SPONSORSHIPS'}
                onClick={() => setSelectedTab('SPONSORSHIPS')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                  activeTab === 'SPONSORSHIPS'
                    ? 'bg-pine text-white'
                    : 'text-ink hover:bg-warm-paper'
                }`}
              >
                <Coins className="w-3.5 h-3.5" aria-hidden="true" />
                赞助台账
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'PUBLICITIES'}
                onClick={() => setSelectedTab('PUBLICITIES')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                  activeTab === 'PUBLICITIES'
                    ? 'bg-pine text-white'
                    : 'text-ink hover:bg-warm-paper'
                }`}
              >
                <Megaphone className="w-3.5 h-3.5" aria-hidden="true" />
                宣传报道
              </button>
            </div>

            {/* Tab 1: 活动管理 */}
            {activeTab === 'ACTIVITIES' ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 flex-1 text-xs">
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="年度（如 2026）"
                      value={actYear}
                      onChange={(e) => {
                        setActYear(e.target.value);
                        setActPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                    <select
                      value={actType}
                      onChange={(e) => {
                        setActType(e.target.value);
                        setActPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    >
                      <option value="">全部活动类型</option>
                      {activeActivityTypes.map((d) => (
                        <option key={d.code} value={d.code}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={actStatus}
                      onChange={(e) => {
                        setActStatus(e.target.value as ActivityStatus | '');
                        setActPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    >
                      <option value="">全部状态</option>
                      {ACTIVITY_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {ACTIVITY_STATUS_LABELS[st]}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="搜索活动标题 / 地点 / 主办方"
                      value={actKeyword}
                      onChange={(e) => {
                        setActKeyword(e.target.value);
                        setActPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                  </div>
                  {view.canWriteActivities ? (
                    <button
                      type="button"
                      onClick={openCreateActivity}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      新建活动
                    </button>
                  ) : null}
                </div>

                {activitiesQuery.isPending ? (
                  <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
                    正在加载活动列表...
                  </div>
                ) : activitiesQuery.isError ? (
                  <div className="rounded-xl border border-status-overdue/30 bg-red-50 p-4 text-xs text-status-overdue">
                    加载活动列表失败：
                    {activitiesQuery.error instanceof Error
                      ? activitiesQuery.error.message
                      : '未知错误'}
                  </div>
                ) : (activitiesQuery.data?.items.length ?? 0) === 0 ? (
                  <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-xs text-ink-muted">
                    暂无匹配的商会活动记录。
                  </div>
                ) : (
                  <div className="space-y-3">
                    {activitiesQuery.data!.items.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-2.5 text-xs"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Link
                                to={`/activities/${item.id}`}
                                className="text-sm font-semibold text-pine hover:underline break-words"
                              >
                                {item.title}
                              </Link>
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${getActivityStatusBadgeClass(item.status)}`}
                              >
                                {ACTIVITY_STATUS_LABELS[item.status]}
                              </span>
                              <span className="inline-flex rounded-full bg-warm-paper border border-warm-border px-2 py-0.5 text-[11px] text-ink-muted">
                                {item.activityTypeLabel}
                              </span>
                            </div>
                            <div className="text-[11px] text-ink-muted break-words">
                              日期：{item.startDate}
                              {item.endDate && item.endDate !== item.startDate
                                ? ` ~ ${item.endDate}`
                                : ''}
                              {item.location ? ` · 地点：${item.location}` : ''}
                              {item.hostOrg ? ` · 主办：${item.hostOrg}` : ''}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {view.canWriteActivities ? (
                              <button
                                type="button"
                                onClick={() => openEditActivity(item)}
                                className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                编辑
                              </button>
                            ) : null}
                            <Link
                              to={`/activities/${item.id}`}
                              className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                            >
                              查看详情与出席 →
                            </Link>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-warm-border/60 text-[11px]">
                          <span className="inline-flex items-center gap-1 rounded-lg bg-warm-paper px-2.5 py-1 text-pine font-medium">
                            <Users className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                            实到去重单位：{item.attendanceStats.attendedUniqueOrgCount} 家（实到{' '}
                            {item.attendanceStats.attendedRecordCount} 人次：本人{' '}
                            {item.attendanceStats.attendedSelfCount} / 代表{' '}
                            {item.attendanceStats.attendedDelegatedCount}）
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-lg bg-warm-paper px-2.5 py-1 text-ink">
                            资金赞助：{formatFenToYuan(item.sponsorshipSummary.cashTotalActiveFen)}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-lg bg-warm-paper px-2.5 py-1 text-ink">
                            实物赞助：{item.sponsorshipSummary.inKindCount} 项
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-lg bg-warm-paper px-2.5 py-1 text-ink-muted">
                            宣传报道：{item.publicityCount} 篇
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {/* Tab 2: 赞助台账（完整视图） */}
            {activeTab === 'SPONSORSHIPS'
              ? renderFullSponsorshipsTab(
                  sponsorshipsQuery.data && !isFinanceSponsorshipList(sponsorshipsQuery.data)
                    ? sponsorshipsQuery.data
                    : undefined,
                )
              : null}

            {/* Tab 3: 宣传报道 */}
            {activeTab === 'PUBLICITIES' ? (
              <div className="space-y-4">
                {publicitiesQuery.data ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                    {PUBLICITY_CHANNEL_TYPES.map((ch) => (
                      <div
                        key={ch}
                        className="rounded-xl border border-warm-border bg-warm-card p-3 text-xs"
                      >
                        <div className="text-[11px] text-ink-muted">
                          {PUBLICITY_CHANNEL_LABELS[ch]}
                        </div>
                        <div className="mt-1 text-base font-semibold text-pine">
                          {publicitiesQuery.data.byChannel[ch] ?? 0} 篇
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 flex-1 text-xs">
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="年度（如 2026）"
                      value={pubYear}
                      onChange={(e) => {
                        setPubYear(e.target.value);
                        setPubPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                    <select
                      value={pubChannel}
                      onChange={(e) => {
                        setPubChannel(e.target.value as PublicityChannelType | '');
                        setPubPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    >
                      <option value="">全部渠道</option>
                      {PUBLICITY_CHANNEL_TYPES.map((ch) => (
                        <option key={ch} value={ch}>
                          {PUBLICITY_CHANNEL_LABELS[ch]}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="搜索标题 / 发布平台 / 报送单位"
                      value={pubKeyword}
                      onChange={(e) => {
                        setPubKeyword(e.target.value);
                        setPubPage(1);
                      }}
                      className="rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                  </div>
                  {view.canWriteActivities ? (
                    <button
                      type="button"
                      onClick={openCreatePublicity}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      登记报道/报送
                    </button>
                  ) : null}
                </div>

                {publicitiesQuery.isPending ? (
                  <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
                    正在加载宣传报道记录...
                  </div>
                ) : publicitiesQuery.isError ? (
                  <div className="rounded-xl border border-status-overdue/30 bg-red-50 p-4 text-xs text-status-overdue">
                    加载失败：
                    {publicitiesQuery.error instanceof Error
                      ? publicitiesQuery.error.message
                      : '未知错误'}
                  </div>
                ) : (publicitiesQuery.data?.items.length ?? 0) === 0 ? (
                  <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-xs text-ink-muted">
                    暂无宣传报道或对外报送记录（本系统仅人工登记，不自动抓取外部站点）。
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {publicitiesQuery.data!.items.map((pub) => {
                      const safeUrl = normalizeSafeExternalUrl(pub.externalUrl);
                      return (
                        <div
                          key={pub.id}
                          className="rounded-xl border border-warm-border bg-warm-card p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[11px] font-medium text-bronze">
                                {PUBLICITY_CHANNEL_LABELS[pub.channelType]}
                              </span>
                              <span className="font-semibold text-ink break-words">
                                {pub.title}
                              </span>
                            </div>
                            <div className="text-[11px] text-ink-muted break-words">
                              日期：{pub.publishedAt} · 平台/报送单位：{pub.platformName}
                              {pub.activityTitle ? (
                                <>
                                  {' · 关联活动：'}
                                  {pub.activityId ? (
                                    <Link
                                      to={`/activities/${pub.activityId}`}
                                      className="text-pine font-medium hover:underline"
                                    >
                                      {pub.activityTitle}
                                    </Link>
                                  ) : (
                                    pub.activityTitle
                                  )}
                                </>
                              ) : null}
                            </div>
                            {pub.remark ? (
                              <div className="text-[11px] text-ink-muted break-words">
                                备注：{pub.remark}
                              </div>
                            ) : null}
                          </div>

                          {safeUrl ? (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper shrink-0"
                            >
                              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                              查看原文
                            </a>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* 1. 新建/编辑活动弹窗 */}
      <ModalDialog
        open={activityModalOpen}
        onOpenChange={setActivityModalOpen}
        title={editingActivity ? '编辑商会活动' : '新建商会活动'}
        size="lg"
      >
        <form noValidate onSubmit={handleActivitySubmit} className="space-y-3 text-xs">
          {formActError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {formActError}
            </div>
          ) : null}
          <label className="block space-y-1">
            <span className="font-medium text-ink">活动标题 *</span>
            <input
              type="text"
              required
              maxLength={160}
              value={formActTitle}
              onChange={(e) => setFormActTitle(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">活动类型 *</span>
              <select
                required
                value={formActType}
                onChange={(e) => setFormActType(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {activeActivityTypes.map((d) => (
                  <option key={d.code} value={d.code}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">状态</span>
              <select
                value={formActStatus}
                onChange={(e) => setFormActStatus(e.target.value as ActivityStatus)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {ACTIVITY_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {ACTIVITY_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">开始日期 *</span>
              <input
                type="date"
                required
                value={formActStartDate}
                onChange={(e) => setFormActStartDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">结束日期（可选）</span>
              <input
                type="date"
                value={formActEndDate}
                onChange={(e) => setFormActEndDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">活动地点</span>
              <input
                type="text"
                maxLength={200}
                value={formActLocation}
                onChange={(e) => setFormActLocation(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">主办/协办方</span>
              <input
                type="text"
                maxLength={160}
                value={formActHostOrg}
                onChange={(e) => setFormActHostOrg(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-medium text-ink">活动摘要备注</span>
            <textarea
              rows={3}
              maxLength={2000}
              value={formActSummary}
              onChange={(e) => setFormActSummary(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setActivityModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saveActivityMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {saveActivityMutation.isPending ? '保存中...' : '保存活动'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 2. 登记企业赞助弹窗 */}
      <ModalDialog
        open={spModalOpen}
        onOpenChange={setSpModalOpen}
        title="登记企业赞助"
        description="资金赞助与年度会费完全独立汇总；实物赞助未知估值请留空，绝不填 0。"
        size="lg"
      >
        <form noValidate onSubmit={handleSponsorshipSubmit} className="space-y-3 text-xs">
          {formSpError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {formSpError}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            {SPONSORSHIP_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setFormSpType(t)}
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  formSpType === t
                    ? 'border-pine bg-pine text-white'
                    : 'border-warm-border bg-white text-ink hover:bg-warm-paper'
                }`}
              >
                {SPONSORSHIP_TYPE_LABELS[t]}
              </button>
            ))}
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">关联活动（可选）</span>
            <select
              value={formSpActivityId}
              onChange={(e) => setFormSpActivityId(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              <option value="">不关联特定活动</option>
              {(activityOptionsQuery.data?.items ?? []).map((act) => (
                <option key={act.id} value={act.id}>
                  {act.startDate} · {act.title}
                </option>
              ))}
            </select>
          </label>

          {/* 赞助单位：站内搜索选择 OR 外部单位名称 */}
          <div className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-2">
            <div className="font-medium text-pine">赞助单位（站内单位与外部单位二选一）*</div>
            {formSpOrgId ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-pine/30 px-3 py-2">
                <span className="font-medium text-ink">{formSpOrgLabel}</span>
                <button
                  type="button"
                  onClick={() => {
                    setFormSpOrgId('');
                    setFormSpOrgLabel('');
                  }}
                  className="text-[11px] text-status-overdue hover:underline"
                >
                  清除重选
                </button>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  placeholder="输入关键词搜索会员单位..."
                  value={formSpOrgQuery}
                  onChange={(e) => setFormSpOrgQuery(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
                {(orgOptionsQuery.data?.items.length ?? 0) > 0 ? (
                  <div
                    data-testid="sp-org-candidates-list"
                    className="max-h-40 overflow-y-auto pr-1 space-y-1"
                  >
                    {orgOptionsQuery.data!.items.map((org) => (
                      <button
                        key={org.id}
                        type="button"
                        onClick={() => {
                          setFormSpOrgId(org.id);
                          setFormSpOrgLabel(org.name);
                          setFormSpExternalOrg('');
                        }}
                        className="w-full text-left rounded-lg border border-warm-border bg-white px-2.5 py-1.5 hover:bg-bronze-soft/50"
                      >
                        {org.name}
                      </button>
                    ))}
                  </div>
                ) : null}
                <input
                  type="text"
                  placeholder="或直接填写外部赞助单位名称"
                  value={formSpExternalOrg}
                  onChange={(e) => setFormSpExternalOrg(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </>
            )}
          </div>

          {/* 可选关联会员（用于同步时间线） */}
          <div className="space-y-1">
            <span className="font-medium text-ink">关联会员（选填，用于写入会员时间线）</span>
            {formSpMemberId ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-pine/30 px-3 py-2">
                <span className="font-medium text-ink">{formSpMemberLabel}</span>
                <button
                  type="button"
                  onClick={() => {
                    setFormSpMemberId('');
                    setFormSpMemberLabel('');
                  }}
                  className="text-[11px] text-status-overdue hover:underline"
                >
                  清除
                </button>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  placeholder="搜索会员姓名或单位（可选）"
                  value={formSpMemberQuery}
                  onChange={(e) => setFormSpMemberQuery(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
                {(memberOptionsQuery.data?.items.length ?? 0) > 0 ? (
                  <div
                    data-testid="sp-member-candidates-list"
                    className="max-h-40 overflow-y-auto pr-1 space-y-1"
                  >
                    {memberOptionsQuery.data!.items.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setFormSpMemberId(m.id);
                          setFormSpMemberLabel(`${m.personName} · ${m.primaryOrgName}`);
                          if (!formSpOrgId) {
                            setFormSpOrgId(m.primaryOrgId);
                            setFormSpOrgLabel(m.primaryOrgName);
                            setFormSpExternalOrg('');
                          }
                        }}
                        className="w-full text-left rounded-lg border border-warm-border bg-white px-2.5 py-1.5 hover:bg-bronze-soft/50"
                      >
                        {m.personName}（{m.primaryOrgName}）
                      </button>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </div>

          {formSpType === 'CASH' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-ink">资金赞助金额（元）*</span>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  placeholder="如 20000"
                  value={formSpCashYuan}
                  onChange={(e) => setFormSpCashYuan(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">当前状态</span>
                <select
                  value={formSpStatus}
                  onChange={(e) => setFormSpStatus(e.target.value as 'PLEDGED' | 'RECEIVED')}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="PLEDGED">已承诺（待到账）</option>
                  <option value="RECEIVED">已到账</option>
                </select>
              </label>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-ink">实物物品说明 *</span>
                  <input
                    type="text"
                    required
                    placeholder="如 红酒 20 箱"
                    value={formSpItemDesc}
                    onChange={(e) => setFormSpItemDesc(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-ink">数量与规格 *</span>
                  <input
                    type="text"
                    required
                    placeholder="如 20 箱"
                    value={formSpItemQty}
                    onChange={(e) => setFormSpItemQty(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-medium text-ink">参考估值（元，未知请留空，绝不填 0）</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="未知估值请保持空白"
                    value={formSpEstYuan}
                    onChange={(e) => setFormSpEstYuan(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-ink">收讫状态</span>
                  <select
                    value={formSpStatus}
                    onChange={(e) => setFormSpStatus(e.target.value as 'PLEDGED' | 'RECEIVED')}
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  >
                    <option value="PLEDGED">已承诺</option>
                    <option value="RECEIVED">已收讫</option>
                  </select>
                </label>
              </div>
            </>
          )}

          {formSpType === 'CASH' && formSpStatus === 'RECEIVED' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-warm-border bg-warm-paper/40 p-3">
              <label className="block space-y-1">
                <span className="font-medium text-ink">到账日期 *</span>
                <input
                  type="date"
                  required
                  value={formSpReceivedAt}
                  onChange={(e) => setFormSpReceivedAt(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">收款方式 *</span>
                <select
                  value={formSpPaymentMethod}
                  onChange={(e) => setFormSpPaymentMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  {PAYMENT_METHODS.map((pm) => (
                    <option key={pm} value={pm}>
                      {PAYMENT_METHOD_LABELS[pm]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">银行回单/凭证号</span>
                <input
                  type="text"
                  value={formSpVoucherNo}
                  onChange={(e) => setFormSpVoucherNo(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">付款账户/付款人</span>
                <input
                  type="text"
                  value={formSpPayerName}
                  onChange={(e) => setFormSpPayerName(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">内部备注（财务不可见）</span>
            <textarea
              rows={2}
              value={formSpInternalRemark}
              onChange={(e) => setFormSpInternalRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="sticky bottom-0 bg-warm-card pt-3 pb-1 border-t border-warm-border flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setSpModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createSponsorshipMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createSponsorshipMutation.isPending ? '提交中...' : '确认登记'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 3. 确认资金赞助到账弹窗 */}
      <ModalDialog
        open={Boolean(confirmTarget)}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null);
        }}
        title="确认资金赞助到账"
        description={
          confirmTarget
            ? `赞助单位：${confirmTarget.sponsorOrgName} · 金额：${formatFenToYuan(confirmTarget.cashAmountFen)}`
            : undefined
        }
      >
        <form noValidate onSubmit={handleConfirmReceiptSubmit} className="space-y-3 text-xs">
          {confirmError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {confirmError}
            </div>
          ) : null}
          <label className="block space-y-1">
            <span className="font-medium text-ink">到账日期 *</span>
            <input
              type="date"
              required
              value={confirmReceivedAt}
              onChange={(e) => setConfirmReceivedAt(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">收款方式 *</span>
            <select
              value={confirmMethod}
              onChange={(e) => setConfirmMethod(e.target.value as PaymentMethod)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              {PAYMENT_METHODS.map((pm) => (
                <option key={pm} value={pm}>
                  {PAYMENT_METHOD_LABELS[pm]}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">回单/凭证号（可选）</span>
            <input
              type="text"
              maxLength={128}
              value={confirmVoucherNo}
              onChange={(e) => setConfirmVoucherNo(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">付款账户/付款人（可选）</span>
            <input
              type="text"
              maxLength={128}
              value={confirmPayerName}
              onChange={(e) => setConfirmPayerName(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setConfirmTarget(null)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={confirmReceiptMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {confirmReceiptMutation.isPending ? '确认中...' : '确认到账'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 4. 作废赞助弹窗 */}
      <ModalDialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => {
          if (!open) setVoidTarget(null);
        }}
        title="作废赞助记录"
        description="作废后将保留审计与历史记录（不物理删除），并自动从有效赞助汇总中排除。"
      >
        <form noValidate onSubmit={handleVoidSubmit} className="space-y-3 text-xs">
          {voidError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {voidError}
            </div>
          ) : null}
          <label className="block space-y-1">
            <span className="font-medium text-ink">作废原因（必填）*</span>
            <textarea
              required
              rows={3}
              maxLength={500}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="请说明作废原因，如录入重复或赞助方变更方式"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setVoidTarget(null)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={voidSponsorshipMutation.isPending}
              className="rounded-lg bg-status-overdue px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60"
            >
              {voidSponsorshipMutation.isPending ? '提交中...' : '确认作废'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 5. 登记宣传报道弹窗 */}
      <ModalDialog
        open={pubModalOpen}
        onOpenChange={setPubModalOpen}
        title="登记宣传报道 / 对外报送"
        description="仅人工录入标题、平台与安全外链（仅支持 http:// 或 https://），系统不自动抓取外站。"
        size="lg"
      >
        <form noValidate onSubmit={handlePublicitySubmit} className="space-y-3 text-xs">
          {formPubError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {formPubError}
            </div>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">渠道类型 *</span>
              <select
                value={formPubChannel}
                onChange={(e) => setFormPubChannel(e.target.value as PublicityChannelType)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {PUBLICITY_CHANNEL_TYPES.map((ch) => (
                  <option key={ch} value={ch}>
                    {PUBLICITY_CHANNEL_LABELS[ch]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">发布/报送日期 *</span>
              <input
                type="date"
                required
                value={formPubPublishedAt}
                onChange={(e) => setFormPubPublishedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-medium text-ink">关联活动（可选）</span>
            <select
              value={formPubActivityId}
              onChange={(e) => setFormPubActivityId(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              <option value="">不关联特定活动</option>
              {(activityOptionsQuery.data?.items ?? []).map((act) => (
                <option key={act.id} value={act.id}>
                  {act.startDate} · {act.title}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">报道/报送标题 *</span>
            <input
              type="text"
              required
              maxLength={200}
              value={formPubTitle}
              onChange={(e) => setFormPubTitle(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">发布平台或报送接收单位 *</span>
            <input
              type="text"
              required
              maxLength={160}
              value={formPubPlatform}
              onChange={(e) => setFormPubPlatform(e.target.value)}
              placeholder="如 天津市宁夏商会微信公众号 / 天津市工商联"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">原文链接（可选，仅支持 http:// 或 https://）</span>
            <input
              type="text"
              maxLength={1000}
              value={formPubUrl}
              onChange={(e) => setFormPubUrl(e.target.value)}
              placeholder="https://..."
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">备注</span>
            <textarea
              rows={2}
              maxLength={1000}
              value={formPubRemark}
              onChange={(e) => setFormPubRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setPubModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createPublicityMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createPublicityMutation.isPending ? '保存中...' : '确认登记'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}
