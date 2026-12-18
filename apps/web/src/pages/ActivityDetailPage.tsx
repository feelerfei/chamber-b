import {
  ACTIVITY_STATUS_LABELS,
  ATTENDANCE_MODE_LABELS,
  ATTENDANCE_MODES,
  ATTENDANCE_STATUS_LABELS,
  ATTENDANCE_STATUSES,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  PUBLICITY_CHANNEL_LABELS,
  PUBLICITY_CHANNEL_TYPES,
  SPONSORSHIP_STATUS_LABELS,
  SPONSORSHIP_TYPE_LABELS,
  SPONSORSHIP_TYPES,
  type ActivityAttendanceDto,
  type AttendanceMode,
  type AttendanceStatus,
  type FullSponsorshipDto,
  type PaymentMethod,
  type PublicityChannelType,
  type SponsorshipType,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Ban,
  Building2,
  CheckCircle2,
  Coins,
  ExternalLink,
  Megaphone,
  Pencil,
  Plus,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import {
  getActivityStatusBadgeClass,
  getAttendanceStatusBadgeClass,
  getSponsorshipStatusBadgeClass,
  isSafeExternalHttpUrl,
  normalizeSafeExternalUrl,
  parsePositiveYuanToFen,
  resolveActivitiesPageView,
} from '../lib/activities-ui';
import {
  activitiesApi,
  ApiClientError,
  membersApi,
  organizationsApi,
  publicitiesApi,
  sponsorshipsApi,
} from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import { formatFenToYuan, getShanghaiTodayIsoDate } from '../lib/format';

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sp-det-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ActivityDetailPage() {
  const { id: activityId = '' } = useParams<{ id: string }>();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const view = useMemo(
    () => resolveActivitiesPageView(user?.permissions ?? []),
    [user?.permissions],
  );

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // 报名/出席弹窗（新建或编辑）
  const [attModalOpen, setAttModalOpen] = useState(false);
  const [editingAtt, setEditingAtt] = useState<ActivityAttendanceDto | null>(null);
  const [memberSearch, setMemberSearch] = useState('');
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [selectedMemberLabel, setSelectedMemberLabel] = useState('');
  const [selectedOrgId, setSelectedOrgId] = useState('');
  const [attMode, setAttMode] = useState<AttendanceMode>('MEMBER_SELF');
  const [attendeeName, setAttendeeName] = useState('');
  const [delegateRole, setDelegateRole] = useState('');
  const [attStatus, setAttStatus] = useState<AttendanceStatus>('ATTENDED');
  const [attRemark, setAttRemark] = useState('');
  const [attError, setAttError] = useState<string | null>(null);

  // 关联赞助登记弹窗
  const [spModalOpen, setSpModalOpen] = useState(false);
  const [spType, setSpType] = useState<SponsorshipType>('CASH');
  const [spOrgQuery, setSpOrgQuery] = useState('');
  const [spOrgId, setSpOrgId] = useState('');
  const [spOrgLabel, setSpOrgLabel] = useState('');
  const [spExternalOrg, setSpExternalOrg] = useState('');
  const [spMemberQuery, setSpMemberQuery] = useState('');
  const [spMemberId, setSpMemberId] = useState('');
  const [spMemberLabel, setSpMemberLabel] = useState('');
  const [spCashYuan, setSpCashYuan] = useState('');
  const [spItemDesc, setSpItemDesc] = useState('');
  const [spItemQty, setSpItemQty] = useState('');
  const [spEstYuan, setSpEstYuan] = useState('');
  const [spStatus, setSpStatus] = useState<'PLEDGED' | 'RECEIVED'>('PLEDGED');
  const [spReceivedAt, setSpReceivedAt] = useState('');
  const [spPaymentMethod, setSpPaymentMethod] = useState<PaymentMethod>('BANK_TRANSFER');
  const [spInternalRemark, setSpInternalRemark] = useState('');
  const [spError, setSpError] = useState<string | null>(null);

  // 确认到账 & 作废弹窗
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

  const [voidTarget, setVoidTarget] = useState<FullSponsorshipDto | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidError, setVoidError] = useState<string | null>(null);

  // 关联宣传登记弹窗
  const [pubModalOpen, setPubModalOpen] = useState(false);
  const [pubChannel, setPubChannel] = useState<PublicityChannelType>('WECHAT_OFFICIAL');
  const [pubTitle, setPubTitle] = useState('');
  const [pubDate, setPubDate] = useState('');
  const [pubPlatform, setPubPlatform] = useState('');
  const [pubUrl, setPubUrl] = useState('');
  const [pubRemark, setPubRemark] = useState('');
  const [pubError, setPubError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['activity-detail', activityId],
    queryFn: () => activitiesApi.get(activityId),
    enabled: Boolean(activityId),
  });

  const memberSearchQuery = useQuery({
    queryKey: ['activity-att-member-search', memberSearch.trim()],
    queryFn: () => membersApi.list({ q: memberSearch.trim(), page: 1, pageSize: 8 }),
    enabled: attModalOpen && !editingAtt && memberSearch.trim().length >= 1,
  });

  const targetMemberIdForOrgs = editingAtt?.memberId ?? selectedMemberId;
  const memberDetailForOrgsQuery = useQuery({
    queryKey: ['activity-att-member-orgs', targetMemberIdForOrgs],
    queryFn: () => membersApi.get(targetMemberIdForOrgs),
    enabled: attModalOpen && Boolean(targetMemberIdForOrgs),
  });

  const spOrgOptionsQuery = useQuery({
    queryKey: ['activity-sp-org-search', spOrgQuery.trim()],
    queryFn: () => organizationsApi.list({ q: spOrgQuery.trim(), page: 1, pageSize: 6 }),
    enabled: spModalOpen && spOrgQuery.trim().length >= 1,
  });

  const spMemberOptionsQuery = useQuery({
    queryKey: ['activity-sp-member-search', spMemberQuery.trim()],
    queryFn: () => membersApi.list({ q: spMemberQuery.trim(), page: 1, pageSize: 6 }),
    enabled: spModalOpen && spMemberQuery.trim().length >= 1,
  });

  const refreshDetail = async (msg: string) => {
    await queryClient.invalidateQueries({ queryKey: ['activity-detail', activityId] });
    await queryClient.invalidateQueries({ queryKey: ['activities-list'] });
    setBannerError(null);
    setBannerSuccess(msg);
  };

  const saveAttendanceMutation = useMutation({
    mutationFn: async () => {
      if (editingAtt) {
        return activitiesApi.updateAttendance(activityId, editingAtt.id, {
          organizationId: selectedOrgId || undefined,
          attendanceMode: attMode,
          ...(attMode === 'DELEGATED'
            ? { attendeeName: attendeeName.trim(), delegateRole: delegateRole.trim() }
            : { delegateRole: null }),
          attendanceStatus: attStatus,
          remark: attRemark.trim() || null,
        });
      }
      return activitiesApi.createAttendance(activityId, {
        memberId: selectedMemberId,
        organizationId: selectedOrgId || undefined,
        attendanceMode: attMode,
        ...(attMode === 'DELEGATED'
          ? { attendeeName: attendeeName.trim(), delegateRole: delegateRole.trim() }
          : {}),
        attendanceStatus: attStatus,
        remark: attRemark.trim() || null,
      });
    },
    onSuccess: async () => {
      setAttModalOpen(false);
      await refreshDetail(editingAtt ? '已更新出席登记信息' : '已登记活动报名/出席记录');
    },
    onError: (err) => {
      setAttError(err instanceof ApiClientError ? err.message : '保存出席记录失败');
    },
  });

  const quickMarkAttendedMutation = useMutation({
    mutationFn: (attendanceId: string) =>
      activitiesApi.updateAttendance(activityId, attendanceId, { attendanceStatus: 'ATTENDED' }),
    onSuccess: async () => {
      await refreshDetail('已标记为「实际出席」，并同步写入会员时间线');
    },
    onError: (err) => {
      setBannerSuccess(null);
      setBannerError(err instanceof ApiClientError ? err.message : '签到失败');
    },
  });

  const deleteAttendanceMutation = useMutation({
    mutationFn: (attendanceId: string) => activitiesApi.deleteAttendance(activityId, attendanceId),
    onSuccess: async () => {
      await refreshDetail('已撤销该未出席报名登记');
    },
    onError: (err) => {
      setBannerSuccess(null);
      setBannerError(err instanceof ApiClientError ? err.message : '撤销登记失败');
    },
  });

  const createSponsorshipMutation = useMutation({
    mutationFn: sponsorshipsApi.create,
    onSuccess: async () => {
      setSpModalOpen(false);
      await refreshDetail('已登记本场活动关联赞助');
    },
    onError: (err) => {
      setSpError(err instanceof ApiClientError ? err.message : '登记赞助失败');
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
      await refreshDetail('已确认资金赞助到账');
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
      await refreshDetail('已作废该赞助记录');
    },
    onError: (err) => {
      setVoidError(err instanceof ApiClientError ? err.message : '作废失败');
    },
  });

  const createPublicityMutation = useMutation({
    mutationFn: publicitiesApi.create,
    onSuccess: async () => {
      setPubModalOpen(false);
      await refreshDetail('已登记本场活动宣传报道/对外报送');
    },
    onError: (err) => {
      setPubError(err instanceof ApiClientError ? err.message : '登记宣传失败');
    },
  });

  const openCreateAttendance = () => {
    setEditingAtt(null);
    setMemberSearch('');
    setSelectedMemberId('');
    setSelectedMemberLabel('');
    setSelectedOrgId('');
    setAttMode('MEMBER_SELF');
    setAttendeeName('');
    setDelegateRole('');
    setAttStatus('ATTENDED');
    setAttRemark('');
    setAttError(null);
    setAttModalOpen(true);
  };

  const openEditAttendance = (att: ActivityAttendanceDto) => {
    setEditingAtt(att);
    setSelectedMemberId(att.memberId);
    setSelectedMemberLabel(att.memberName);
    setSelectedOrgId(att.organizationId);
    setAttMode(att.attendanceMode);
    setAttendeeName(att.attendeeName);
    setDelegateRole(att.delegateRole ?? '');
    setAttStatus(att.attendanceStatus);
    setAttRemark(att.remark ?? '');
    setAttError(null);
    setAttModalOpen(true);
  };

  const handleAttendanceSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAttError(null);
    if (!editingAtt && !selectedMemberId) {
      setAttError('请搜索并选择关联会员');
      return;
    }
    if (attMode === 'DELEGATED') {
      if (!attendeeName.trim()) {
        setAttError('委派代表出席时必须填写实际出席人姓名');
        return;
      }
      if (!delegateRole.trim()) {
        setAttError('委派代表出席时必须填写代表身份或职务');
        return;
      }
    }
    saveAttendanceMutation.mutate();
  };

  const handleSpSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSpError(null);
    if (!spOrgId && !spExternalOrg.trim()) {
      setSpError('请选择会员单位或填写外部赞助单位名称');
      return;
    }
    if (spType === 'CASH') {
      const fen = parsePositiveYuanToFen(spCashYuan);
      if (fen === null) {
        setSpError('资金赞助金额须为大于 0 的数字');
        return;
      }
      if (spStatus === 'RECEIVED' && !spReceivedAt) {
        setSpError('请填写到账日期');
        return;
      }
      if (spStatus === 'RECEIVED' && spReceivedAt > getShanghaiTodayIsoDate()) {
        setSpError('到账日期不能晚于今天');
        return;
      }
      createSponsorshipMutation.mutate({
        activityId,
        organizationId: spOrgId || null,
        externalSponsorName: spOrgId ? null : spExternalOrg.trim(),
        memberId: spMemberId || null,
        sponsorshipType: 'CASH',
        cashAmountFen: fen,
        status: spStatus,
        receivedAt: spStatus === 'RECEIVED' ? spReceivedAt : null,
        paymentMethod: spStatus === 'RECEIVED' ? spPaymentMethod : null,
        internalRemark: spInternalRemark.trim() || null,
      });
    } else {
      if (!spItemDesc.trim() || !spItemQty.trim()) {
        setSpError('实物赞助必须填写物品说明与数量规格');
        return;
      }
      let estFen: number | null = null;
      if (spEstYuan.trim().length > 0) {
        estFen = parsePositiveYuanToFen(spEstYuan);
        if (estFen === null) {
          setSpError('实物估值若填写须大于 0（未知请留空，严禁填 0）');
          return;
        }
      }
      createSponsorshipMutation.mutate({
        activityId,
        organizationId: spOrgId || null,
        externalSponsorName: spOrgId ? null : spExternalOrg.trim(),
        memberId: spMemberId || null,
        sponsorshipType: 'IN_KIND',
        itemDescription: spItemDesc.trim(),
        itemQuantity: spItemQty.trim(),
        estimatedValueFen: estFen,
        status: spStatus,
        internalRemark: spInternalRemark.trim() || null,
      });
    }
  };

  const handlePubSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPubError(null);
    if (!pubTitle.trim() || !pubPlatform.trim()) {
      setPubError('请填写宣传报道标题与发布平台/报送单位');
      return;
    }
    if (!pubDate) {
      setPubError('请选择发布/报送日期');
      return;
    }
    if (pubUrl.trim().length > 0 && !isSafeExternalHttpUrl(pubUrl)) {
      setPubError('外链地址仅允许 http:// 或 https:// 协议');
      return;
    }
    createPublicityMutation.mutate({
      activityId,
      channelType: pubChannel,
      title: pubTitle.trim(),
      publishedAt: pubDate,
      platformName: pubPlatform.trim(),
      externalUrl: pubUrl.trim() || null,
      remark: pubRemark.trim() || null,
    });
  };

  const detail = detailQuery.data;
  const selectableOrgs = useMemo(() => {
    const m = memberDetailForOrgsQuery.data;
    if (!m) return [];
    return [
      { id: m.primaryOrganization.organizationId, label: `${m.primaryOrganization.name}（主单位）` },
      ...m.affiliatedOrganizations.map((o) => ({
        id: o.organizationId,
        label: `${o.name}（关联单位）`,
      })),
    ];
  }, [memberDetailForOrgsQuery.data]);

  return (
    <AppShell
      title={detail ? `活动详情 · ${detail.title}` : '活动详情'}
      subtitle={detail ? `${detail.startDate} · ${detail.activityTypeLabel}` : '查看活动出席去重统计、赞助与宣传记录'}
    >
      <div className="space-y-4">
        <div>
          <Link
            to="/activities"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-pine hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            返回活动与赞助列表
          </Link>
        </div>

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

        {detailQuery.isPending ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
            正在加载活动详情...
          </div>
        ) : detailQuery.isError || !detail ? (
          <div className="rounded-xl border border-status-overdue/30 bg-red-50 p-6 text-center text-xs text-status-overdue">
            加载活动详情失败：
            {detailQuery.error instanceof Error ? detailQuery.error.message : '活动不存在'}
          </div>
        ) : (
          <>
            {/* 1. 活动摘要卡 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base sm:text-lg font-semibold text-pine break-words">
                  {detail.title}
                </h2>
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${getActivityStatusBadgeClass(detail.status)}`}
                >
                  {ACTIVITY_STATUS_LABELS[detail.status]}
                </span>
                <span className="inline-flex rounded-full bg-warm-paper border border-warm-border px-2.5 py-0.5 text-xs text-ink-muted">
                  {detail.activityTypeLabel}
                </span>
              </div>
              <div className="text-ink-muted break-words">
                活动日期：{detail.startDate}
                {detail.endDate && detail.endDate !== detail.startDate
                  ? ` ~ ${detail.endDate}`
                  : ''}
                {detail.location ? ` · 地点：${detail.location}` : ''}
                {detail.hostOrg ? ` · 主办/协办：${detail.hostOrg}` : ''}
              </div>
              {detail.summary ? (
                <p className="text-ink leading-relaxed break-words">{detail.summary}</p>
              ) : null}
            </section>

            {/* 2. 出席去重统计卡片 */}
            <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
              <div className="rounded-xl border border-pine/30 bg-pine text-white p-3.5">
                <div className="text-[11px] text-white/80 flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                  实到去重单位数
                </div>
                <div
                  data-testid="stat-unique-org-count"
                  className="mt-1 text-xl font-semibold text-white"
                >
                  {detail.attendanceStats.attendedUniqueOrgCount} 家
                </div>
              </div>
              <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
                <div className="text-[11px] text-ink-muted">实际出席人次</div>
                <div className="mt-1 text-lg font-semibold text-pine">
                  {detail.attendanceStats.attendedRecordCount} 人次
                </div>
              </div>
              <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
                <div className="text-[11px] text-ink-muted">会员本人出席</div>
                <div className="mt-1 text-lg font-semibold text-status-paid">
                  {detail.attendanceStats.attendedSelfCount} 人次
                </div>
              </div>
              <div className="rounded-xl border border-warm-border bg-warm-card p-3.5">
                <div className="text-[11px] text-ink-muted">委派代表出席</div>
                <div className="mt-1 text-lg font-semibold text-bronze">
                  {detail.attendanceStats.attendedDelegatedCount} 人次
                </div>
              </div>
              <div className="rounded-xl border border-warm-border bg-warm-card p-3.5 col-span-2 sm:col-span-1">
                <div className="text-[11px] text-ink-muted">有效报名总数</div>
                <div className="mt-1 text-lg font-semibold text-ink">
                  {detail.attendanceStats.registeredCount} 人次
                </div>
              </div>
            </section>

            {/* 3. 报名与实际出席名单 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">
                    报名与出席名单（同单位多人自动按单位去重统计）
                  </h3>
                </div>
                {view.canWriteActivities ? (
                  <button
                    type="button"
                    onClick={openCreateAttendance}
                    className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    登记报名 / 出席
                  </button>
                ) : null}
              </div>

              {detail.attendances.length === 0 ? (
                <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/40 p-4 text-xs text-ink-muted">
                  暂无报名或出席记录。
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  {detail.attendances.map((att) => (
                    <div
                      key={att.id}
                      className="rounded-xl border border-warm-border bg-warm-paper/40 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-ink">{att.attendeeName}</span>
                          {att.attendanceMode === 'MEMBER_SELF' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-pine/10 border border-pine/25 px-2 py-0.5 text-[11px] font-medium text-pine">
                              <UserCheck className="w-3 h-3" aria-hidden="true" />
                              会员本人
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-bronze-soft border border-bronze/40 px-2 py-0.5 text-[11px] font-medium text-bronze">
                              委派代表 · {att.delegateRole ?? '代表'}（代表会员：{att.memberName}）
                            </span>
                          )}
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${getAttendanceStatusBadgeClass(att.attendanceStatus)}`}
                          >
                            {ATTENDANCE_STATUS_LABELS[att.attendanceStatus]}
                          </span>
                        </div>
                        <div className="text-[11px] text-ink-muted break-words">
                          所属单位：{att.organizationName} ·{' '}
                          <Link
                            to={`/members/${att.memberId}`}
                            className="text-pine hover:underline"
                          >
                            查看会员档案 →
                          </Link>
                          {att.remark ? ` · 备注：${att.remark}` : ''}
                        </div>
                      </div>

                      {view.canWriteActivities ? (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {att.attendanceStatus !== 'ATTENDED' ? (
                            <button
                              type="button"
                              onClick={() => quickMarkAttendedMutation.mutate(att.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-pine px-2.5 py-1 text-[11px] font-medium text-white hover:bg-pine-hover"
                            >
                              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                              标为实到
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => openEditAttendance(att)}
                            className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper"
                          >
                            <Pencil className="w-3 h-3" aria-hidden="true" />
                            编辑
                          </button>
                          {att.attendanceStatus !== 'ATTENDED' ? (
                            <button
                              type="button"
                              onClick={() => deleteAttendanceMutation.mutate(att.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-status-overdue/30 bg-red-50/70 px-2.5 py-1 text-[11px] font-medium text-status-overdue hover:bg-red-50"
                            >
                              <Trash2 className="w-3 h-3" aria-hidden="true" />
                              撤销
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 4. 关联赞助记录 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Coins className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">
                    本场活动赞助（资金 {formatFenToYuan(detail.sponsorshipSummary.cashTotalActiveFen)}{' '}
                    · 实物 {detail.sponsorshipSummary.inKindCount} 项）
                  </h3>
                </div>
                {view.canWriteActivities ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSpType('CASH');
                      setSpOrgQuery('');
                      setSpOrgId('');
                      setSpOrgLabel('');
                      setSpExternalOrg('');
                      setSpMemberQuery('');
                      setSpMemberId('');
                      setSpMemberLabel('');
                      setSpCashYuan('');
                      setSpItemDesc('');
                      setSpItemQty('');
                      setSpEstYuan('');
                      setSpStatus('PLEDGED');
                      setSpReceivedAt(getShanghaiTodayIsoDate());
                      setSpPaymentMethod('BANK_TRANSFER');
                      setSpInternalRemark('');
                      setSpError(null);
                      setSpModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    登记本场赞助
                  </button>
                ) : null}
              </div>

              {detail.sponsorships.length === 0 ? (
                <div className="text-xs text-ink-muted">暂无关联赞助记录。</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {detail.sponsorships.map((sp) => (
                    <div
                      key={sp.id}
                      className="rounded-xl border border-warm-border bg-warm-paper/40 p-3 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-pine/10 px-2 py-0.5 text-[11px] font-medium text-pine">
                            {SPONSORSHIP_TYPE_LABELS[sp.sponsorshipType]}
                          </span>
                          <span className="font-semibold text-ink break-words">
                            {sp.sponsorOrgName}
                          </span>
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${getSponsorshipStatusBadgeClass(sp.status)}`}
                          >
                            {SPONSORSHIP_STATUS_LABELS[sp.status]}
                          </span>
                        </div>
                        {sp.sponsorshipType === 'CASH' ? (
                          <div className="font-semibold text-pine">
                            {formatFenToYuan(sp.cashAmountFen)}
                          </div>
                        ) : (
                          <div className="text-ink break-words">
                            {sp.itemDescription} × {sp.itemQuantity} · 估值：
                            {sp.estimatedValueFen !== null
                              ? formatFenToYuan(sp.estimatedValueFen)
                              : '未估值（不填 0）'}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {sp.sponsorshipType === 'CASH' &&
                        sp.status === 'PLEDGED' &&
                        view.canConfirmCashSponsorship &&
                        sp.cashAmountFen !== null ? (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmTarget({
                                id: sp.id,
                                sponsorOrgName: sp.sponsorOrgName,
                                cashAmountFen: sp.cashAmountFen!,
                                idempotencyKey: generateIdempotencyKey(),
                              });
                              setConfirmReceivedAt(getShanghaiTodayIsoDate());
                              setConfirmMethod('BANK_TRANSFER');
                              setConfirmVoucherNo('');
                              setConfirmPayerName('');
                              setConfirmError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-pine px-2.5 py-1 text-[11px] font-medium text-white hover:bg-pine-hover"
                          >
                            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                            确认到账
                          </button>
                        ) : null}
                        {sp.status !== 'VOIDED' && view.canVoidSponsorship ? (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTarget(sp);
                              setVoidReason('');
                              setVoidError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-status-overdue/30 bg-red-50/70 px-2.5 py-1 text-[11px] font-medium text-status-overdue hover:bg-red-50"
                          >
                            <Ban className="w-3 h-3" aria-hidden="true" />
                            作废
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 5. 关联宣传报道 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Megaphone className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">
                    本场活动宣传报道与对外报送（{detail.publicities.length} 篇）
                  </h3>
                </div>
                {view.canWriteActivities ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPubChannel('WECHAT_OFFICIAL');
                      setPubTitle('');
                      setPubDate(getShanghaiTodayIsoDate());
                      setPubPlatform('');
                      setPubUrl('');
                      setPubRemark('');
                      setPubError(null);
                      setPubModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    登记本场宣传
                  </button>
                ) : null}
              </div>

              {detail.publicities.length === 0 ? (
                <div className="text-xs text-ink-muted">暂无关联宣传报道记录。</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {detail.publicities.map((pub) => {
                    const safeUrl = normalizeSafeExternalUrl(pub.externalUrl);
                    return (
                      <div
                        key={pub.id}
                        className="rounded-xl border border-warm-border bg-warm-paper/40 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[11px] font-medium text-bronze">
                              {PUBLICITY_CHANNEL_LABELS[pub.channelType]}
                            </span>
                            <span className="font-semibold text-ink break-words">{pub.title}</span>
                          </div>
                          <div className="text-[11px] text-ink-muted break-words">
                            {pub.publishedAt} · {pub.platformName}
                            {pub.remark ? ` · ${pub.remark}` : ''}
                          </div>
                        </div>
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper shrink-0"
                          >
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            查看原文
                          </a>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* 报名/出席弹窗 */}
      <ModalDialog
        open={attModalOpen}
        onOpenChange={setAttModalOpen}
        title={editingAtt ? '编辑活动出席登记' : '登记报名 / 实际出席'}
        description="明确区分会员本人出席与委派代表出席（委派代表须填写实际出席人姓名与职务，保留被代表会员）。"
        size="lg"
      >
        <form noValidate onSubmit={handleAttendanceSubmit} className="space-y-3 text-xs">
          {attError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {attError}
            </div>
          ) : null}

          {editingAtt ? (
            <div className="rounded-lg bg-warm-paper/70 px-3 py-2 text-ink">
              关联会员：<span className="font-semibold">{editingAtt.memberName}</span>
            </div>
          ) : (
            <div className="space-y-1.5">
              <span className="font-medium text-ink">关联会员 *</span>
              {selectedMemberId ? (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-pine/30 px-3 py-2">
                  <span className="font-medium text-ink">{selectedMemberLabel}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedMemberId('');
                      setSelectedMemberLabel('');
                      setSelectedOrgId('');
                    }}
                    className="text-[11px] text-status-overdue hover:underline"
                  >
                    重选
                  </button>
                </div>
              ) : (
                <>
                  <input
                    type="text"
                    placeholder="输入会员姓名或单位名搜索..."
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                  {(memberSearchQuery.data?.items.length ?? 0) > 0 ? (
                    <div
                      data-testid="att-member-candidates-list"
                      className="max-h-40 overflow-y-auto pr-1 space-y-1"
                    >
                      {memberSearchQuery.data!.items.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setSelectedMemberId(m.id);
                            setSelectedMemberLabel(`${m.personName} · ${m.primaryOrgName}`);
                            setSelectedOrgId(m.primaryOrgId);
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
          )}

          {selectableOrgs.length > 0 ? (
            <label className="block space-y-1">
              <span className="font-medium text-ink">代表单位（默认主单位，可选关联单位）</span>
              <select
                value={selectedOrgId}
                onChange={(e) => setSelectedOrgId(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {selectableOrgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            {ATTENDANCE_MODES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setAttMode(m)}
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  attMode === m
                    ? 'border-pine bg-pine text-white'
                    : 'border-warm-border bg-white text-ink hover:bg-warm-paper'
                }`}
              >
                {ATTENDANCE_MODE_LABELS[m]}
              </button>
            ))}
          </div>

          {attMode === 'DELEGATED' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-bronze/35 bg-bronze-soft/35 p-3">
              <label className="block space-y-1">
                <span className="font-medium text-ink">实际出席代表姓名 *</span>
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={attendeeName}
                  onChange={(e) => setAttendeeName(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">代表身份 / 职务 *</span>
                <input
                  type="text"
                  required
                  maxLength={64}
                  placeholder="如 总经理助理 / 财务总监"
                  value={delegateRole}
                  onChange={(e) => setDelegateRole(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">出席状态</span>
            <select
              value={attStatus}
              onChange={(e) => setAttStatus(e.target.value as AttendanceStatus)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              {ATTENDANCE_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {ATTENDANCE_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">备注</span>
            <input
              type="text"
              maxLength={500}
              value={attRemark}
              onChange={(e) => setAttRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="sticky bottom-0 bg-warm-card pt-3 pb-1 border-t border-warm-border flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAttModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saveAttendanceMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {saveAttendanceMutation.isPending ? '保存中...' : '保存登记'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 登记本场赞助弹窗 */}
      <ModalDialog
        open={spModalOpen}
        onOpenChange={setSpModalOpen}
        title="登记本场活动赞助"
        description="资金赞助独立于年度会费；实物赞助未知估值请留空，绝不填 0。"
        size="lg"
      >
        <form noValidate onSubmit={handleSpSubmit} className="space-y-3 text-xs">
          {spError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {spError}
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            {SPONSORSHIP_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setSpType(t)}
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  spType === t
                    ? 'border-pine bg-pine text-white'
                    : 'border-warm-border bg-white text-ink hover:bg-warm-paper'
                }`}
              >
                {SPONSORSHIP_TYPE_LABELS[t]}
              </button>
            ))}
          </div>

          <div className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-2">
            <div className="font-medium text-pine">赞助单位（站内单位与外部单位二选一）*</div>
            {spOrgId ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-pine/30 px-3 py-2">
                <span className="font-medium text-ink">{spOrgLabel}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSpOrgId('');
                    setSpOrgLabel('');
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
                  placeholder="搜索会员单位..."
                  value={spOrgQuery}
                  onChange={(e) => setSpOrgQuery(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
                {(spOrgOptionsQuery.data?.items.length ?? 0) > 0 ? (
                  <div
                    data-testid="sp-org-candidates-list"
                    className="max-h-40 overflow-y-auto pr-1 space-y-1"
                  >
                    {spOrgOptionsQuery.data!.items.map((org) => (
                      <button
                        key={org.id}
                        type="button"
                        onClick={() => {
                          setSpOrgId(org.id);
                          setSpOrgLabel(org.name);
                          setSpExternalOrg('');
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
                  placeholder="或输入外部赞助单位名称"
                  value={spExternalOrg}
                  onChange={(e) => setSpExternalOrg(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </>
            )}
          </div>

          <div className="space-y-1">
            <span className="font-medium text-ink">关联会员（可选）</span>
            {spMemberId ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-pine/30 px-3 py-2">
                <span>{spMemberLabel}</span>
                <button
                  type="button"
                  onClick={() => {
                    setSpMemberId('');
                    setSpMemberLabel('');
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
                  placeholder="搜索关联会员（可选）"
                  value={spMemberQuery}
                  onChange={(e) => setSpMemberQuery(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
                {(spMemberOptionsQuery.data?.items.length ?? 0) > 0 ? (
                  <div
                    data-testid="sp-member-candidates-list"
                    className="max-h-40 overflow-y-auto pr-1 space-y-1"
                  >
                    {spMemberOptionsQuery.data!.items.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setSpMemberId(m.id);
                          setSpMemberLabel(`${m.personName} · ${m.primaryOrgName}`);
                          if (!spOrgId) {
                            setSpOrgId(m.primaryOrgId);
                            setSpOrgLabel(m.primaryOrgName);
                            setSpExternalOrg('');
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

          {spType === 'CASH' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-ink">资金赞助金额（元）*</span>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  value={spCashYuan}
                  onChange={(e) => setSpCashYuan(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">状态</span>
                <select
                  value={spStatus}
                  onChange={(e) => setSpStatus(e.target.value as 'PLEDGED' | 'RECEIVED')}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="PLEDGED">已承诺</option>
                  <option value="RECEIVED">已到账</option>
                </select>
              </label>
              {spStatus === 'RECEIVED' ? (
                <>
                  <label className="block space-y-1">
                    <span className="font-medium text-ink">到账日期 *</span>
                    <input
                      type="date"
                      required
                      value={spReceivedAt}
                      onChange={(e) => setSpReceivedAt(e.target.value)}
                      className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-ink">收款方式 *</span>
                    <select
                      value={spPaymentMethod}
                      onChange={(e) => setSpPaymentMethod(e.target.value as PaymentMethod)}
                      className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    >
                      {PAYMENT_METHODS.map((pm) => (
                        <option key={pm} value={pm}>
                          {PAYMENT_METHOD_LABELS[pm]}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : null}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-ink">物品说明 *</span>
                <input
                  type="text"
                  required
                  value={spItemDesc}
                  onChange={(e) => setSpItemDesc(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-ink">数量规格 *</span>
                <input
                  type="text"
                  required
                  value={spItemQty}
                  onChange={(e) => setSpItemQty(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span className="font-medium text-ink">参考估值（元，未知留空，绝不填 0）</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={spEstYuan}
                  onChange={(e) => setSpEstYuan(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            </div>
          )}

          <label className="block space-y-1">
            <span className="font-medium text-ink">内部备注</span>
            <input
              type="text"
              value={spInternalRemark}
              onChange={(e) => setSpInternalRemark(e.target.value)}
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
              {createSponsorshipMutation.isPending ? '保存中...' : '确认登记'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 确认到账弹窗 */}
      <ModalDialog
        open={Boolean(confirmTarget)}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null);
        }}
        title="确认资金赞助到账"
        description={
          confirmTarget
            ? `${confirmTarget.sponsorOrgName} · ${formatFenToYuan(confirmTarget.cashAmountFen)}`
            : undefined
        }
      >
        <form
          noValidate
          onSubmit={(e) => {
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
          }}
          className="space-y-3 text-xs"
        >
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
            <span className="font-medium text-ink">回单/凭证号</span>
            <input
              type="text"
              value={confirmVoucherNo}
              onChange={(e) => setConfirmVoucherNo(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">付款人/账户</span>
            <input
              type="text"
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
              确认到账
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 作废赞助弹窗 */}
      <ModalDialog
        open={Boolean(voidTarget)}
        onOpenChange={(open) => {
          if (!open) setVoidTarget(null);
        }}
        title="作废赞助记录"
      >
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!voidTarget) return;
            setVoidError(null);
            if (!voidReason.trim()) {
              setVoidError('请填写作废原因');
              return;
            }
            voidSponsorshipMutation.mutate({ id: voidTarget.id, voidReason: voidReason.trim() });
          }}
          className="space-y-3 text-xs"
        >
          {voidError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {voidError}
            </div>
          ) : null}
          <label className="block space-y-1">
            <span className="font-medium text-ink">作废原因 *</span>
            <textarea
              required
              rows={3}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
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
              确认作废
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 登记本场宣传弹窗 */}
      <ModalDialog
        open={pubModalOpen}
        onOpenChange={setPubModalOpen}
        title="登记本场活动宣传报道"
        size="lg"
      >
        <form noValidate onSubmit={handlePubSubmit} className="space-y-3 text-xs">
          {pubError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {pubError}
            </div>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">渠道类型 *</span>
              <select
                value={pubChannel}
                onChange={(e) => setPubChannel(e.target.value as PublicityChannelType)}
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
                value={pubDate}
                onChange={(e) => setPubDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="font-medium text-ink">标题 *</span>
            <input
              type="text"
              required
              value={pubTitle}
              onChange={(e) => setPubTitle(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">发布平台 / 报送单位 *</span>
            <input
              type="text"
              required
              value={pubPlatform}
              onChange={(e) => setPubPlatform(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">外链地址（可选，仅支持 http:// 或 https://）</span>
            <input
              type="text"
              value={pubUrl}
              onChange={(e) => setPubUrl(e.target.value)}
              placeholder="https://..."
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium text-ink">备注</span>
            <input
              type="text"
              value={pubRemark}
              onChange={(e) => setPubRemark(e.target.value)}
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
              确认登记
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}
