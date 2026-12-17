import {
  COMM_REPLY_TYPE_LABELS,
  CONTACT_RELATION_ROLE_LABELS,
  CONTACT_RELATION_ROLES,
  DUES_STATUS_LABELS,
  GENDER_LABELS,
  GENDERS,
  MEMBERSHIP_STATUS_LABELS,
  MEMBERSHIP_STATUSES,
  MISSING_INFO_FIELD_LABELS,
  QUALIFICATION_RESULT_LABELS,
  QUALIFICATION_RESULTS,
  QUALIFICATION_TYPE_LABELS,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type ContactRelationRole,
  type Gender,
  type MemberDetailDto,
  type MemberQualificationDto,
  type MembershipStatus,
  type OrganizationContactDto,
  type QualificationResult,
  type QualificationType,
  type StandardTitleCode,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileCheck2,
  History,
  MessageSquarePlus,
  Pencil,
  Plus,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Tag,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { RecordCommunicationDialog } from '../components/RecordCommunicationDialog';
import { ApiClientError, configApi, membersApi, organizationsApi } from '../lib/api-client';
import { getTimelineEventMeta } from '../lib/activities-ui';
import { useAuth } from '../lib/auth-context';
import {
  formatBeijingDateTime,
  formatFenToYuan,
  formatFileSize,
  getDuesStatusBadgeClass,
  getShanghaiTodayIsoDate,
} from '../lib/format';

function membershipStatusClass(status: MembershipStatus): string {
  switch (status) {
    case 'NORMAL':
      return 'bg-emerald-50 text-status-paid border-status-paid/30';
    case 'WITHDRAWN':
      return 'bg-slate-100 text-status-pending border-slate-300';
    case 'EXPELLED':
      return 'bg-red-50 text-status-overdue border-status-overdue/30';
    case 'PENDING_VERIFY':
      return 'bg-amber-50 text-status-deferred border-status-deferred/30';
  }
}

function qualResultClass(result: QualificationResult): string {
  switch (result) {
    case 'VERIFIED':
      return 'bg-emerald-50 text-status-paid border-status-paid/30';
    case 'UNQUALIFIED':
      return 'bg-red-50 text-status-overdue border-status-overdue/30';
    case 'PENDING':
      return 'bg-amber-50 text-status-deferred border-status-deferred/30';
  }
}

function getDetailPhone(detail: MemberDetailDto): string | null {
  return 'phone' in detail ? detail.phone : null;
}

function getContactPhone(contact: OrganizationContactDto): string | null {
  return 'phone' in contact ? contact.phone : null;
}

export function MemberDetailPage() {
  const { id: memberId = '' } = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const canWrite = hasPermission('members:write');
  const canChangeStatus = hasPermission('members:status_change');
  const canReadPhone = hasPermission('members:read_phone');
  const canWriteComm = hasPermission('dues:comm_write');
  const canReadActivities = hasPermission('activities:read');
  const canReadServices = hasPermission('services:read');

  const [commTarget, setCommTarget] = useState<{
    assessmentId: string;
    contextLabel: string;
  } | null>(null);

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [showApprovalHistory, setShowApprovalHistory] = useState(false);

  // 编辑基本档案弹窗
  const [editOpen, setEditOpen] = useState(false);
  const [editPersonName, setEditPersonName] = useState('');
  const [editGender, setEditGender] = useState<Gender | ''>('');
  const [editPhone, setEditPhone] = useState('');
  const [editArchiveNo, setEditArchiveNo] = useState('');
  const [editJoinedAt, setEditJoinedAt] = useState('');
  const [editApprovedAt, setEditApprovedAt] = useState('');
  const [editRemark, setEditRemark] = useState('');
  const [editOrgName, setEditOrgName] = useState('');
  const [editOrgUnitType, setEditOrgUnitType] = useState('');
  const [editOrgIndustry, setEditOrgIndustry] = useState('');
  const [editOrgAddress, setEditOrgAddress] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  // 变更会籍状态弹窗
  const [statusOpen, setStatusOpen] = useState(false);
  const [targetStatus, setTargetStatus] = useState<MembershipStatus>('NORMAL');
  const [statusReason, setStatusReason] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);

  // 调整职务弹窗
  const [titleOpen, setTitleOpen] = useState(false);
  const [nextTitleCode, setNextTitleCode] = useState<StandardTitleCode | ''>('');
  const [titleStartedAt, setTitleStartedAt] = useState('');
  const [titleReason, setTitleReason] = useState('');
  const [titleError, setTitleError] = useState<string | null>(null);

  // 资格核验弹窗
  const [editingQual, setEditingQual] = useState<MemberQualificationDto | null>(null);
  const [qualResult, setQualResult] = useState<QualificationResult>('PENDING');
  const [qualEvidence, setQualEvidence] = useState('');
  const [qualVerifiedAt, setQualVerifiedAt] = useState('');
  const [qualError, setQualError] = useState<string | null>(null);

  // 挂接关联单位 / 切换主单位弹窗
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [orgRelationType, setOrgRelationType] = useState<'AFFILIATED' | 'PRIMARY'>('AFFILIATED');
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [orgNameInput, setOrgNameInput] = useState('');
  const [orgUnitTypeInput, setOrgUnitTypeInput] = useState('');
  const [orgIndustryInput, setOrgIndustryInput] = useState('');
  const [orgAddressInput, setOrgAddressInput] = useState('');
  const [orgModalError, setOrgModalError] = useState<string | null>(null);

  // 单位联系人弹窗
  const [contactOrgTarget, setContactOrgTarget] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [contactName, setContactName] = useState('');
  const [contactGender, setContactGender] = useState<Gender | ''>('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactRole, setContactRole] = useState<ContactRelationRole>('DAILY_CONTACT');
  const [contactError, setContactError] = useState<string | null>(null);

  // 单位资源标签维护弹窗
  const [tagOrgTarget, setTagOrgTarget] = useState<{ id: string; name: string } | null>(null);
  const [selectedTagCodes, setSelectedTagCodes] = useState<string[]>([]);
  const [tagModalError, setTagModalError] = useState<string | null>(null);

  // 签批文件上传/替换弹窗
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalFile, setApprovalFile] = useState<File | null>(null);
  const [approvalNote, setApprovalNote] = useState('');
  const [approvalError, setApprovalError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['member-detail', memberId],
    queryFn: () => membersApi.get(memberId),
    enabled: Boolean(memberId),
  });

  const dictQuery = useQuery({
    queryKey: ['config-dictionaries'],
    queryFn: () => configApi.getDictionaries(),
  });

  const orgSuggestQuery = useQuery({
    queryKey: ['organizations-suggest-detail', orgNameInput.trim()],
    queryFn: () => organizationsApi.list({ q: orgNameInput.trim(), page: 1, pageSize: 5 }),
    enabled: orgModalOpen && orgNameInput.trim().length >= 2 && selectedOrgId === null,
  });

  const syncDetail = async (updated: MemberDetailDto, message: string) => {
    queryClient.setQueryData(['member-detail', memberId], updated);
    await queryClient.invalidateQueries({ queryKey: ['members'] });
    setBannerError(null);
    setBannerSuccess(message);
  };

  const updateMemberMutation = useMutation({
    mutationFn: (payload: Parameters<typeof membersApi.update>[1]) =>
      membersApi.update(memberId, payload),
    onSuccess: async (updated) => {
      setEditOpen(false);
      await syncDetail(updated, '已更新会员基本档案与主单位信息');
    },
    onError: (err) => {
      setEditError(err instanceof ApiClientError ? err.message : '保存档案失败');
    },
  });

  const changeStatusMutation = useMutation({
    mutationFn: (payload: Parameters<typeof membersApi.changeStatus>[1]) =>
      membersApi.changeStatus(memberId, payload),
    onSuccess: async (updated) => {
      setStatusOpen(false);
      setStatusReason('');
      await syncDetail(
        updated,
        `会籍状态已变更为「${MEMBERSHIP_STATUS_LABELS[updated.membershipStatus]}」`,
      );
    },
    onError: (err) => {
      setStatusError(err instanceof ApiClientError ? err.message : '变更状态失败');
    },
  });

  const changeTitleMutation = useMutation({
    mutationFn: (payload: Parameters<typeof membersApi.changeTitle>[1]) =>
      membersApi.changeTitle(memberId, payload),
    onSuccess: async (updated) => {
      setTitleOpen(false);
      setTitleReason('');
      await syncDetail(
        updated,
        updated.currentTitleName
          ? `在任职务已调整为「${updated.currentTitleName}」`
          : '已清空当前在任职务（历史任期已保留）',
      );
    },
    onError: (err) => {
      setTitleError(err instanceof ApiClientError ? err.message : '调整职务失败');
    },
  });

  const updateQualMutation = useMutation({
    mutationFn: (args: {
      type: QualificationType;
      payload: Parameters<typeof membersApi.updateQualification>[2];
    }) => membersApi.updateQualification(memberId, args.type, args.payload),
    onSuccess: async (updated) => {
      const qualLabel = editingQual
        ? QUALIFICATION_TYPE_LABELS[editingQual.qualificationType]
        : '入会资格';
      setEditingQual(null);
      await syncDetail(updated, `已更新「${qualLabel}」核验结果`);
    },
    onError: (err) => {
      setQualError(err instanceof ApiClientError ? err.message : '更新核验结果失败');
    },
  });

  const upsertOrgMutation = useMutation({
    mutationFn: (payload: Parameters<typeof membersApi.upsertOrganization>[1]) =>
      membersApi.upsertOrganization(memberId, payload),
    onSuccess: async (updated) => {
      setOrgModalOpen(false);
      await syncDetail(updated, '已更新会员单位关联信息');
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : '更新单位关联失败';
      if (orgModalOpen) {
        setOrgModalError(msg);
      } else {
        setBannerSuccess(null);
        setBannerError(msg);
      }
    },
  });

  const removeOrgMutation = useMutation({
    mutationFn: (orgId: string) => membersApi.removeOrganization(memberId, orgId),
    onSuccess: async (updated) => {
      await syncDetail(updated, '已解除关联单位');
    },
    onError: (err) => {
      setBannerSuccess(null);
      setBannerError(err instanceof ApiClientError ? err.message : '解除关联单位失败');
    },
  });

  const addContactMutation = useMutation({
    mutationFn: (args: {
      orgId: string;
      payload: Parameters<typeof membersApi.addOrganizationContact>[2];
    }) => membersApi.addOrganizationContact(memberId, args.orgId, args.payload),
    onSuccess: async (updated) => {
      setContactOrgTarget(null);
      await syncDetail(updated, '已新增单位联系人');
    },
    onError: (err) => {
      setContactError(err instanceof ApiClientError ? err.message : '新增联系人失败');
    },
  });

  const removeContactMutation = useMutation({
    mutationFn: (args: { orgId: string; contactId: string }) =>
      membersApi.removeOrganizationContact(memberId, args.orgId, args.contactId),
    onSuccess: async (updated) => {
      await syncDetail(updated, '已移除单位联系人');
    },
    onError: (err) => {
      setBannerSuccess(null);
      setBannerError(err instanceof ApiClientError ? err.message : '移除联系人失败');
    },
  });

  const uploadApprovalMutation = useMutation({
    mutationFn: (args: { file: File; note?: string }) =>
      membersApi.uploadApprovalFile(memberId, args.file, args.note),
    onSuccess: async (updated) => {
      setApprovalOpen(false);
      setApprovalFile(null);
      setApprovalNote('');
      await syncDetail(updated, '签批文件已归档（历史版本完整保留）');
    },
    onError: (err) => {
      setApprovalError(err instanceof ApiClientError ? err.message : '上传签批文件失败');
    },
  });

  const updateOrgTagsMutation = useMutation({
    mutationFn: (args: { orgId: string; tagCodes: string[] }) =>
      membersApi.updateOrganizationResourceTags(memberId, args.orgId, {
        tagCodes: args.tagCodes,
      }),
    onSuccess: async () => {
      setTagOrgTarget(null);
      setTagModalError(null);
      setBannerError(null);
      setBannerSuccess('已更新单位资源标签并同步记录时间线与审计日志');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['member-detail', memberId] }),
        queryClient.invalidateQueries({ queryKey: ['members'] }),
        queryClient.invalidateQueries({ queryKey: ['services-matching-enterprises'] }),
      ]);
    },
    onError: (err) => {
      setTagModalError(err instanceof ApiClientError ? err.message : '保存资源标签失败');
    },
  });

  const detail = detailQuery.data;
  const activeUnitTypes = (dictQuery.data?.unitTypes ?? []).filter((d) => d.isActive);
  const activeIndustries = (dictQuery.data?.industries ?? []).filter((d) => d.isActive);
  const activeResourceTags = (dictQuery.data?.resourceTags ?? []).filter((d) => d.isActive);

  const openTagModal = (org: {
    organizationId: string;
    name: string;
    resourceTags: Array<{ code: string; label: string }>;
  }) => {
    setTagOrgTarget({ id: org.organizationId, name: org.name });
    setSelectedTagCodes(org.resourceTags.map((t) => t.code));
    setTagModalError(null);
  };

  const toggleTagSelection = (code: string) => {
    setSelectedTagCodes((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const openEditDialog = (m: MemberDetailDto) => {
    setEditPersonName(m.personName);
    setEditGender(m.gender ?? '');
    setEditPhone(getDetailPhone(m) ?? '');
    setEditArchiveNo(m.archiveNo ?? '');
    setEditJoinedAt(m.joinedAt ?? '');
    setEditApprovedAt(m.approvedAt ?? '');
    setEditRemark(m.remark ?? '');
    setEditOrgName(m.primaryOrganization.name);
    setEditOrgUnitType(m.primaryOrganization.unitTypeCode ?? '');
    setEditOrgIndustry(m.primaryOrganization.industryCode ?? '');
    setEditOrgAddress(m.primaryOrganization.address ?? '');
    setEditError(null);
    setEditOpen(true);
  };

  const openStatusDialog = (m: MemberDetailDto) => {
    setTargetStatus(m.membershipStatus === 'NORMAL' ? 'PENDING_VERIFY' : 'NORMAL');
    setStatusReason('');
    setStatusError(null);
    setStatusOpen(true);
  };

  const openTitleDialog = (m: MemberDetailDto) => {
    setNextTitleCode(m.currentTitleCode ?? '');
    setTitleStartedAt('');
    setTitleReason('');
    setTitleError(null);
    setTitleOpen(true);
  };

  const openQualDialog = (q: MemberQualificationDto) => {
    setEditingQual(q);
    setQualResult(q.result);
    setQualEvidence(q.evidence ?? '');
    setQualVerifiedAt(q.verifiedAt ?? '');
    setQualError(null);
  };

  const openOrgModal = (relationType: 'AFFILIATED' | 'PRIMARY') => {
    setOrgRelationType(relationType);
    setSelectedOrgId(null);
    setOrgNameInput('');
    setOrgUnitTypeInput('');
    setOrgIndustryInput('');
    setOrgAddressInput('');
    setOrgModalError(null);
    setOrgModalOpen(true);
  };

  const handleEditSubmit = (e: FormEvent) => {
    e.preventDefault();
    setEditError(null);
    updateMemberMutation.mutate({
      personName: editPersonName.trim(),
      gender: editGender || null,
      ...(canReadPhone ? { phone: editPhone.trim() || null } : {}),
      archiveNo: editArchiveNo.trim() || null,
      joinedAt: editJoinedAt || null,
      approvedAt: editApprovedAt || null,
      remark: editRemark.trim() || null,
      primaryOrgName: editOrgName.trim(),
      primaryOrgUnitTypeCode: editOrgUnitType || null,
      primaryOrgIndustryCode: editOrgIndustry || null,
      primaryOrgAddress: editOrgAddress.trim() || null,
    });
  };

  const handleStatusSubmit = (e: FormEvent) => {
    e.preventDefault();
    setStatusError(null);
    if (!statusReason.trim()) {
      setStatusError('请填写变更原因');
      return;
    }
    changeStatusMutation.mutate({ targetStatus, reason: statusReason.trim() });
  };

  const handleTitleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTitleError(null);
    changeTitleMutation.mutate({
      titleCode: nextTitleCode || null,
      startedAt: titleStartedAt || null,
      changeReason: titleReason.trim() || null,
    });
  };

  const handleQualSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingQual) return;
    setQualError(null);
    updateQualMutation.mutate({
      type: editingQual.qualificationType,
      payload: {
        result: qualResult,
        evidence: qualEvidence.trim() || null,
        verifiedAt: qualVerifiedAt || null,
      },
    });
  };

  const handleOrgSubmit = (e: FormEvent) => {
    e.preventDefault();
    setOrgModalError(null);
    if (!selectedOrgId && !orgNameInput.trim()) {
      setOrgModalError('请选择已有单位或输入单位名称');
      return;
    }
    upsertOrgMutation.mutate({
      relationType: orgRelationType,
      ...(selectedOrgId
        ? { organizationId: selectedOrgId }
        : {
            name: orgNameInput.trim(),
            unitTypeCode: orgUnitTypeInput || null,
            industryCode: orgIndustryInput || null,
            address: orgAddressInput.trim() || null,
          }),
    });
  };

  const handleContactSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!contactOrgTarget) return;
    setContactError(null);
    if (!contactName.trim()) {
      setContactError('请输入联系人姓名');
      return;
    }
    addContactMutation.mutate({
      orgId: contactOrgTarget.id,
      payload: {
        name: contactName.trim(),
        gender: contactGender || null,
        ...(canReadPhone ? { phone: contactPhone.trim() || null } : {}),
        relationRole: contactRole,
        isPrimaryContact: false,
      },
    });
  };

  const handleApprovalSubmit = (e: FormEvent) => {
    e.preventDefault();
    setApprovalError(null);
    if (!approvalFile) {
      setApprovalError('请选择要上传的 JPG、PNG 或 PDF 签批文件');
      return;
    }
    uploadApprovalMutation.mutate({ file: approvalFile, note: approvalNote });
  };

  const historicalApprovalFiles = (detail?.approvalFiles ?? []).filter((f) => !f.isCurrent);

  return (
    <AppShell
      title={detail ? `会员档案 · ${detail.personName}` : '会员档案详情'}
      subtitle={detail ? detail.primaryOrganization.name : '查看与维护会员单位、职务、资格与签批归档'}
    >
      <div className="space-y-4">
        <div>
          <Link
            to="/members"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-pine hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            返回会员名册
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
            正在加载会员详情...
          </div>
        ) : detailQuery.isError || !detail ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-status-overdue">
            加载会员档案失败：
            {detailQuery.error instanceof Error ? detailQuery.error.message : '会员不存在'}
          </div>
        ) : (
          <>
            {/* 1. 顶部会员摘要卡 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold text-pine break-words">
                      {detail.personName}
                    </h2>
                    <span
                      className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-medium ${membershipStatusClass(detail.membershipStatus)}`}
                    >
                      {MEMBERSHIP_STATUS_LABELS[detail.membershipStatus]}
                    </span>
                    <span className="inline-flex rounded-full bg-bronze-soft border border-bronze/35 px-2.5 py-0.5 text-xs font-medium text-bronze">
                      {detail.currentTitleName ?? '暂无在任职务'}
                    </span>
                  </div>
                  <div className="text-xs text-ink break-words">
                    主单位：<span className="font-medium">{detail.primaryOrganization.name}</span>
                  </div>
                  <div className="text-xs text-ink-muted">
                    纸质档案编号：{detail.archiveNo ?? '待补录'} · 入会日期：
                    {detail.joinedAt ?? '待补录'}
                  </div>
                </div>

                {canWrite || canChangeStatus ? (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {canWrite ? (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditDialog(detail)}
                          className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          编辑基本档案
                        </button>
                        <button
                          type="button"
                          onClick={() => openTitleDialog(detail)}
                          className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                        >
                          <Award className="w-3.5 h-3.5" aria-hidden="true" />
                          调整职务
                        </button>
                      </>
                    ) : null}
                    {canChangeStatus ? (
                      <button
                        type="button"
                        onClick={() => openStatusDialog(detail)}
                        className="inline-flex items-center gap-1 rounded-lg border border-status-deferred/40 bg-amber-50/70 px-3 py-1.5 text-xs font-medium text-status-deferred hover:bg-amber-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        变更会籍状态
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {detail.missingInfoCount > 0 ? (
                <div className="rounded-lg border border-status-deferred/30 bg-amber-50/70 px-3 py-2 text-xs text-status-deferred flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="min-w-0">
                    <span className="font-medium">信息待补（{detail.missingInfoCount} 项）：</span>
                    <span className="break-words">
                      {detail.missingFields.map((f) => MISSING_INFO_FIELD_LABELS[f]).join('、')}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-status-paid/30 bg-emerald-50/70 px-3 py-2 text-xs text-status-paid flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>7 项基础档案与入会资格核验信息已完整补齐。</span>
                </div>
              )}
            </section>

            {/* 2. 基本档案信息 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <h3 className="text-sm font-semibold text-pine">基本档案信息</h3>
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <div className="rounded-lg bg-warm-paper/60 px-3 py-2">
                  <dt className="text-ink-muted">会员姓名</dt>
                  <dd className="mt-0.5 font-medium text-ink">{detail.personName}</dd>
                </div>
                <div className="rounded-lg bg-warm-paper/60 px-3 py-2">
                  <dt className="text-ink-muted">性别</dt>
                  <dd className="mt-0.5 font-medium text-ink">
                    {detail.gender ? GENDER_LABELS[detail.gender] : '未填写'}
                  </dd>
                </div>
                {canReadPhone ? (
                  <div className="rounded-lg bg-warm-paper/60 px-3 py-2">
                    <dt className="text-ink-muted">手机号</dt>
                    <dd className="mt-0.5 font-mono font-medium text-ink">
                      {getDetailPhone(detail) ?? '未填写'}
                    </dd>
                  </div>
                ) : null}
                <div className="rounded-lg bg-warm-paper/60 px-3 py-2">
                  <dt className="text-ink-muted">纸质档案编号</dt>
                  <dd className="mt-0.5 font-medium text-ink">{detail.archiveNo ?? '待补录'}</dd>
                </div>
                <div className="rounded-lg bg-warm-paper/60 px-3 py-2">
                  <dt className="text-ink-muted">入会日期</dt>
                  <dd className="mt-0.5 font-medium text-ink">{detail.joinedAt ?? '待补录'}</dd>
                </div>
                <div className="rounded-lg bg-warm-paper/60 px-3 py-2">
                  <dt className="text-ink-muted">获批日期</dt>
                  <dd className="mt-0.5 font-medium text-ink">{detail.approvedAt ?? '未填写'}</dd>
                </div>
                <div className="rounded-lg bg-warm-paper/60 px-3 py-2 sm:col-span-2 lg:col-span-3">
                  <dt className="text-ink-muted">档案备注</dt>
                  <dd className="mt-0.5 text-ink break-words">{detail.remark ?? '无'}</dd>
                </div>
              </dl>
            </section>

            {/* 3. 两项独立入会资格核验卡 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-bronze" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-pine">两项入会资格独立核验</h3>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {detail.qualifications.map((q) => (
                  <div
                    key={q.id}
                    data-testid={`qual-card-${q.qualificationType}`}
                    className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-pine">
                        {QUALIFICATION_TYPE_LABELS[q.qualificationType]}
                      </span>
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${qualResultClass(q.result)}`}
                      >
                        {QUALIFICATION_RESULT_LABELS[q.result]}
                      </span>
                    </div>
                    <div className="text-ink-muted break-words">
                      核验依据：<span className="text-ink">{q.evidence ?? '尚未登记'}</span>
                    </div>
                    <div className="text-[11px] text-ink-muted">
                      核验日期：{q.verifiedAt ?? '—'} · 核验人：{q.verifiedByDisplayName ?? '—'}
                    </div>
                    {canWrite ? (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => openQualDialog(q)}
                          className="rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper"
                        >
                          更新核验
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>

            {/* 4. 主单位与关联单位管理 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">主单位与关联单位</h3>
                </div>
                {canWrite ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openOrgModal('AFFILIATED')}
                      className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      新增关联单位
                    </button>
                    <button
                      type="button"
                      onClick={() => openOrgModal('PRIMARY')}
                      className="inline-flex items-center gap-1 rounded-lg border border-bronze/40 bg-bronze-soft px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-bronze/15"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      切换主单位
                    </button>
                  </div>
                ) : null}
              </div>

              {/* 主单位卡片 */}
              <div className="rounded-xl border border-pine/25 bg-warm-paper/55 p-3.5 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="rounded bg-pine px-2 py-0.5 text-[11px] font-medium text-white shrink-0">
                      主单位
                    </span>
                    <span className="font-semibold text-ink break-words">
                      {detail.primaryOrganization.name}
                    </span>
                  </div>
                  {canWrite ? (
                    <button
                      type="button"
                      onClick={() => {
                        setContactOrgTarget({
                          id: detail.primaryOrganization.organizationId,
                          name: detail.primaryOrganization.name,
                        });
                        setContactName('');
                        setContactGender('');
                        setContactPhone('');
                        setContactRole('DAILY_CONTACT');
                        setContactError(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper"
                    >
                      <UserPlus className="w-3 h-3" aria-hidden="true" />
                      新增联系人
                    </button>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-ink-muted">
                  <div>
                    单位类型：
                    <span className="text-ink">
                      {detail.primaryOrganization.unitTypeLabel ?? '待补录'}
                    </span>
                  </div>
                  <div>
                    所属行业：
                    <span className="text-ink">
                      {detail.primaryOrganization.industryLabel ??
                        detail.primaryOrganization.rawIndustryText ??
                        '待补录'}
                    </span>
                  </div>
                  <div className="break-words">
                    地址：<span className="text-ink">{detail.primaryOrganization.address ?? '—'}</span>
                  </div>
                </div>

                {/* 主单位企业资源标签（Spec 06 §三 F13.1） */}
                <div className="pt-2 border-t border-warm-border/70 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-ink-muted">企业资源标签</span>
                    {canWrite ? (
                      <button
                        type="button"
                        data-testid="edit-primary-org-tags-btn"
                        onClick={() => openTagModal(detail.primaryOrganization)}
                        className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper"
                      >
                        <Tag className="w-3 h-3" aria-hidden="true" />
                        维护标签
                      </button>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.primaryOrganization.resourceTags.length === 0 ? (
                      <span className="text-[11px] text-ink-muted">尚未打标</span>
                    ) : (
                      detail.primaryOrganization.resourceTags.map((tag) => (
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

                {/* 单位联系人 */}
                <div className="pt-2 border-t border-warm-border/70 space-y-1.5">
                  <div className="text-[11px] font-medium text-ink-muted">单位联系人</div>
                  <div className="space-y-1">
                    {detail.primaryOrganization.contacts.map((c) => (
                      <div
                        key={c.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white border border-warm-border/70 px-2.5 py-1.5"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-medium text-ink">{c.personName}</span>
                          <span className="rounded bg-warm-paper px-1.5 py-0.5 text-[11px] text-ink-muted">
                            {CONTACT_RELATION_ROLE_LABELS[c.relationRole]}
                          </span>
                          {canReadPhone ? (
                            <span className="font-mono text-[11px] text-ink-muted">
                              {getContactPhone(c) ?? '未填电话'}
                            </span>
                          ) : null}
                        </div>
                        {canWrite && c.relationRole !== 'MEMBER_SELF' ? (
                          <button
                            type="button"
                            onClick={() =>
                              removeContactMutation.mutate({
                                orgId: detail.primaryOrganization.organizationId,
                                contactId: c.id,
                              })
                            }
                            className="inline-flex items-center gap-0.5 text-[11px] text-status-overdue hover:underline"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            移除
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* 关联单位列表 */}
              {detail.affiliatedOrganizations.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-ink-muted">
                    关联单位（{detail.affiliatedOrganizations.length} 家，仅档案关联不重复计收会费）
                  </div>
                  <div className="space-y-2">
                    {detail.affiliatedOrganizations.map((org) => (
                      <div
                        key={org.linkId}
                        className="rounded-xl border border-warm-border bg-white p-3 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="font-medium text-ink break-words">{org.name}</div>
                          <div className="text-[11px] text-ink-muted">
                            {org.unitTypeLabel ?? '单位类型未填'} · {org.industryLabel ?? '行业未填'}
                          </div>
                          {org.resourceTags.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {org.resourceTags.map((tag) => (
                                <span
                                  key={tag.code}
                                  className="inline-flex items-center rounded-full bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[10px] font-medium text-bronze"
                                >
                                  {tag.label}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        {canWrite ? (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => openTagModal(org)}
                              className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper"
                            >
                              <Tag className="w-3 h-3" aria-hidden="true" />
                              标签
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                upsertOrgMutation.mutate({
                                  organizationId: org.organizationId,
                                  relationType: 'PRIMARY',
                                })
                              }
                              className="rounded-lg border border-warm-border bg-warm-paper px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-bronze-soft"
                            >
                              设为主单位
                            </button>
                            <button
                              type="button"
                              onClick={() => removeOrgMutation.mutate(org.organizationId)}
                              className="rounded-lg border border-status-overdue/30 bg-red-50/70 px-2.5 py-1 text-[11px] font-medium text-status-overdue hover:bg-red-50"
                            >
                              解除关联
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-ink-muted">暂无关联单位。</div>
              )}
            </section>

            {/* 5. 职务任期与历史 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Award className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">在任职务与历史任期</h3>
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    onClick={() => openTitleDialog(detail)}
                    className="rounded-lg border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    调整 / 清空职务
                  </button>
                ) : null}
              </div>

              {detail.titleTenures.length === 0 ? (
                <div className="text-xs text-ink-muted">暂无职务任期记录。</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {detail.titleTenures.map((tenure) => (
                    <div
                      key={tenure.id}
                      className={`rounded-lg border p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 ${
                        tenure.isCurrent
                          ? 'border-bronze/40 bg-bronze-soft/60'
                          : 'border-warm-border bg-warm-paper/40'
                      }`}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-pine">{tenure.titleName}</span>
                          {tenure.isCurrent ? (
                            <span className="rounded-full bg-pine px-2 py-0.5 text-[10px] font-medium text-white">
                              当前在任
                            </span>
                          ) : (
                            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] text-ink-muted">
                              历史任期
                            </span>
                          )}
                        </div>
                        {tenure.changeReason ? (
                          <div className="text-ink-muted break-words">
                            说明：{tenure.changeReason}
                          </div>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-ink-muted shrink-0">
                        {tenure.startedAt ?? '起始日未填'} ~{' '}
                        {tenure.isCurrent ? '至今' : (tenure.endedAt ?? '—')}
                        {tenure.createdByDisplayName ? ` · 经办人：${tenure.createdByDisplayName}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 6. 获批入会申请表签批归档 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">入会签批文件归档</h3>
                </div>
                {canWrite ? (
                  <button
                    type="button"
                    onClick={() => {
                      setApprovalFile(null);
                      setApprovalNote('');
                      setApprovalError(null);
                      setApprovalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    {detail.currentApprovalFile ? '替换签批文件' : '上传签批文件'}
                  </button>
                ) : null}
              </div>

              {detail.currentApprovalFile ? (
                <div className="rounded-xl border border-pine/25 bg-warm-paper/60 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-status-paid px-1.5 py-0.5 text-[10px] font-medium text-white">
                        当前有效版本
                      </span>
                      <span className="font-semibold text-ink break-all">
                        {detail.currentApprovalFile.originalFilename}
                      </span>
                    </div>
                    <div className="text-[11px] text-ink-muted">
                      大小：{formatFileSize(detail.currentApprovalFile.sizeBytes)} · 上传人：
                      {detail.currentApprovalFile.uploadedByDisplayName} · 时间：
                      {formatBeijingDateTime(detail.currentApprovalFile.uploadedAt)}
                    </div>
                    {detail.currentApprovalFile.note ? (
                      <div className="text-ink-muted break-words">
                        备注：{detail.currentApprovalFile.note}
                      </div>
                    ) : null}
                  </div>

                  <a
                    href={detail.currentApprovalFile.downloadUrl}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    下载文件
                  </a>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/40 p-4 text-xs text-ink-muted">
                  尚未上传获批入会申请表签批照片或 PDF（支持 JPG / PNG / PDF，单文件不超过 10MB）。
                </div>
              )}

              {historicalApprovalFiles.length > 0 ? (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setShowApprovalHistory((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-pine hover:underline"
                  >
                    <History className="w-3.5 h-3.5" aria-hidden="true" />
                    历史签批版本（{historicalApprovalFiles.length} 份已归档保留）
                    {showApprovalHistory ? (
                      <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                  </button>

                  {showApprovalHistory ? (
                    <div className="space-y-2">
                      {historicalApprovalFiles.map((file) => (
                        <div
                          key={file.id}
                          className="rounded-lg border border-warm-border bg-white p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-medium text-ink break-all">
                              {file.originalFilename}
                            </div>
                            <div className="text-[11px] text-ink-muted">
                              {formatFileSize(file.sizeBytes)} · {file.uploadedByDisplayName} ·{' '}
                              {formatBeijingDateTime(file.uploadedAt)}
                              {file.note ? ` · ${file.note}` : ''}
                            </div>
                          </div>
                          <a
                            href={file.downloadUrl}
                            className="inline-flex items-center justify-center gap-1 rounded-lg border border-warm-border bg-warm-paper px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-bronze-soft shrink-0"
                          >
                            <Download className="w-3 h-3" aria-hidden="true" />
                            下载历史版
                          </a>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>

            {/* 7. 历年会费摘要区（兼容 T5/T6） */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex items-center gap-2">
                <ReceiptText className="w-4 h-4 text-bronze" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-pine">历年会费摘要</h3>
              </div>

              {detail.annualDuesSummaries.length === 0 ? (
                <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/40 p-4 text-xs text-ink-muted">
                  暂无历年会费应缴记录（批量生成年度会费应缴后，此处将自动汇总历年应缴、已收、未收与状态）。
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  {detail.annualDuesSummaries.map((d) => (
                    <div
                      key={d.assessmentId}
                      className="rounded-lg border border-warm-border bg-warm-paper/40 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                    >
                      <Link
                        to={`/dues/assessments/${d.assessmentId}`}
                        className="flex-1 min-w-0 space-y-1 hover:opacity-85 transition-opacity"
                      >
                        <div className="flex flex-wrap items-center gap-2 font-semibold text-pine">
                          <span>
                            {d.year} 年度 · {d.titleNameSnapshot ?? '无职务快照'}
                          </span>
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${getDuesStatusBadgeClass(d.status)}`}
                          >
                            {DUES_STATUS_LABELS[d.status]}
                          </span>
                        </div>
                        <div className="text-[11px] text-ink-muted break-words">
                          主单位快照：{d.primaryOrgNameSnapshot} · 截止日：{d.effectiveDueDate}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-[11px] text-ink">
                          <span>应缴：{formatFenToYuan(d.expectedAmountFen)}</span>
                          <span>已收：{formatFenToYuan(d.paidAmountFen)}</span>
                          <span>
                            {d.overpaidAmountFen > 0
                              ? `超额：${formatFenToYuan(d.overpaidAmountFen)}`
                              : `未收：${formatFenToYuan(d.unpaidAmountFen)}`}
                          </span>
                          <span className="font-medium text-pine">查看会费详情 →</span>
                        </div>
                      </Link>
                      {canWriteComm ? (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            data-testid={`member-dues-comm-btn-${d.assessmentId}`}
                            onClick={() =>
                              setCommTarget({
                                assessmentId: d.assessmentId,
                                contextLabel: `${d.year} 年度 · ${detail.personName} · ${d.primaryOrgNameSnapshot}`,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                          >
                            <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                            登记沟通
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 8. 会籍状态历史 + 倒序业务时间线 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-bronze" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-pine">业务时间线（按时间倒序）</h3>
              </div>

              {detail.statusHistories.length > 0 ? (
                <div className="rounded-lg border border-warm-border bg-warm-paper/50 p-3 space-y-1.5 text-xs">
                  <div className="font-medium text-pine">会籍状态手工变更记录</div>
                  {detail.statusHistories.map((h) => (
                    <div key={h.id} className="text-ink-muted break-words">
                      <span className="text-ink font-medium">
                        {MEMBERSHIP_STATUS_LABELS[h.fromStatus]} →{' '}
                        {MEMBERSHIP_STATUS_LABELS[h.toStatus]}
                      </span>
                      {' · '}原因：{h.reason}（经办人：{h.changedByDisplayName}，
                      {formatBeijingDateTime(h.changedAt)}）
                    </div>
                  ))}
                </div>
              ) : null}

              {detail.timeline.length === 0 ? (
                <div className="text-xs text-ink-muted">暂无业务时间线记录。</div>
              ) : (
                <ol className="space-y-3 border-l-2 border-warm-border pl-4">
                  {detail.timeline.map((event) => {
                    const meta = getTimelineEventMeta(event.eventType);
                    const linkedActivityId =
                      typeof event.payload?.activityId === 'string' &&
                      event.payload.activityId.length > 0
                        ? event.payload.activityId
                        : null;
                    return (
                      <li key={event.id} className="relative text-xs">
                        <span
                          className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-bronze ring-4 ring-warm-card"
                          aria-hidden="true"
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium shrink-0 ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          <span className="text-ink font-medium break-words">{event.summary}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-muted">
                          <span>
                            经办人：<span className="text-ink">{event.actorDisplayName}</span>
                          </span>
                          <span>· {formatBeijingDateTime(event.occurredAt)}</span>
                          {canReadActivities && linkedActivityId ? (
                            <Link
                              to={`/activities/${linkedActivityId}`}
                              className="font-medium text-pine hover:underline"
                            >
                              查看关联活动 →
                            </Link>
                          ) : null}
                          {canReadServices &&
                          (event.eventType === 'SERVICE_OUTCOME_RECORDED' ||
                            event.eventType === 'SERVICE_VISIT_RECORDED' ||
                            event.eventType === 'SERVICE_REQUEST_CREATED') ? (
                            <Link
                              to="/services"
                              className="font-medium text-teal-800 hover:underline"
                            >
                              查看来访与服务 →
                            </Link>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </>
        )}
      </div>

      {/* 编辑基本档案弹窗 */}
      <ModalDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        title="编辑基本档案与主单位信息"
        description="会籍状态不可在此处修改，请使用专用的“变更会籍状态”按钮。"
        size="lg"
      >
        <form onSubmit={handleEditSubmit} className="space-y-3 text-xs">
          {editError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {editError}
            </div>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">会员姓名</span>
              <input
                type="text"
                required
                value={editPersonName}
                onChange={(e) => setEditPersonName(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">性别</span>
              <select
                value={editGender}
                onChange={(e) => setEditGender(e.target.value as Gender | '')}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                <option value="">暂不填写</option>
                {GENDERS.map((g) => (
                  <option key={g} value={g}>
                    {GENDER_LABELS[g]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {canReadPhone ? (
              <label className="block space-y-1">
                <span className="font-medium text-ink">手机号</span>
                <input
                  type="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            ) : null}
            <label className="block space-y-1">
              <span className="font-medium text-ink">纸质档案编号</span>
              <input
                type="text"
                value={editArchiveNo}
                onChange={(e) => setEditArchiveNo(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">入会日期</span>
              <input
                type="date"
                value={editJoinedAt}
                onChange={(e) => setEditJoinedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">获批日期</span>
              <input
                type="date"
                value={editApprovedAt}
                onChange={(e) => setEditApprovedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">主单位名称</span>
            <input
              type="text"
              required
              value={editOrgName}
              onChange={(e) => setEditOrgName(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">主单位类型</span>
              <select
                value={editOrgUnitType}
                onChange={(e) => setEditOrgUnitType(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                <option value="">暂不填写</option>
                {activeUnitTypes.map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">主单位所属行业</span>
              <select
                value={editOrgIndustry}
                onChange={(e) => setEditOrgIndustry(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                <option value="">暂不填写</option>
                {activeIndustries.map((ind) => (
                  <option key={ind.code} value={ind.code}>
                    {ind.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">主单位办公地址</span>
            <input
              type="text"
              value={editOrgAddress}
              onChange={(e) => setEditOrgAddress(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">档案备注</span>
            <textarea
              rows={2}
              value={editRemark}
              onChange={(e) => setEditRemark(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setEditOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={updateMemberMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {updateMemberMutation.isPending ? '保存中...' : '保存修改'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 手工变更会籍状态弹窗 */}
      <ModalDialog
        open={statusOpen}
        onOpenChange={setStatusOpen}
        title="手工变更会籍状态"
        description="系统绝不自动变更会籍状态；手工变更必须填写明确原因并永久留痕。"
      >
        <form noValidate onSubmit={handleStatusSubmit} className="space-y-3 text-xs">
          {statusError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {statusError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">目标会籍状态</span>
            <select
              value={targetStatus}
              onChange={(e) => setTargetStatus(e.target.value as MembershipStatus)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              {MEMBERSHIP_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {MEMBERSHIP_STATUS_LABELS[st]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              变更原因 <span className="text-status-overdue">*</span>
            </span>
            <textarea
              required
              rows={3}
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="请填写明确业务原因（如书面退会申请、理事会除名决议等）"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setStatusOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={changeStatusMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {changeStatusMutation.isPending ? '提交中...' : '确认变更'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 调整/清空在任职务弹窗 */}
      <ModalDialog
        open={titleOpen}
        onOpenChange={setTitleOpen}
        title="调整 / 清空在任职务"
        description="切换职务时自动结束旧任期并保留历史记录；选择“暂无在任职务”可清空当前职务。"
      >
        <form onSubmit={handleTitleSubmit} className="space-y-3 text-xs">
          {titleError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {titleError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">目标在任职务</span>
            <select
              value={nextTitleCode}
              onChange={(e) => setNextTitleCode(e.target.value as StandardTitleCode | '')}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              <option value="">暂无在任职务（清空当前职务）</option>
              {STANDARD_TITLE_CODES.map((code) => (
                <option key={code} value={code}>
                  {STANDARD_TITLE_LABELS[code]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">新任期起始日期（允许留空）</span>
            <input
              type="date"
              disabled={!nextTitleCode}
              value={titleStartedAt}
              onChange={(e) => setTitleStartedAt(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink disabled:bg-warm-paper/60"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">职务变动说明</span>
            <textarea
              rows={2}
              value={titleReason}
              onChange={(e) => setTitleReason(e.target.value)}
              placeholder="可选，如理事会换届调整"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setTitleOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={changeTitleMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {changeTitleMutation.isPending ? '保存中...' : '确认调整'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 更新入会资格核验弹窗 */}
      <ModalDialog
        open={Boolean(editingQual)}
        onOpenChange={(open) => {
          if (!open) setEditingQual(null);
        }}
        title={
          editingQual
            ? `更新入会资格 · ${QUALIFICATION_TYPE_LABELS[editingQual.qualificationType]}`
            : '更新入会资格'
        }
        description="两项资格各自独立核验；标注为“已核实”或“不符合”后均不再计入信息待补。"
      >
        <form onSubmit={handleQualSubmit} className="space-y-3 text-xs">
          {qualError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {qualError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">核验结果</span>
            <select
              value={qualResult}
              onChange={(e) => {
                const nextResult = e.target.value as QualificationResult;
                setQualResult(nextResult);
                // BUG-08: 切换为「已核实」或「不符合」时若核验日期为空，默认预填今日北京时间日期
                if (
                  (nextResult === 'VERIFIED' || nextResult === 'UNQUALIFIED') &&
                  !qualVerifiedAt.trim()
                ) {
                  setQualVerifiedAt(getShanghaiTodayIsoDate());
                } else if (nextResult === 'PENDING') {
                  setQualVerifiedAt('');
                }
              }}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            >
              {QUALIFICATION_RESULTS.map((r) => (
                <option key={r} value={r}>
                  {QUALIFICATION_RESULT_LABELS[r]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">核验日期</span>
            <input
              type="date"
              value={qualVerifiedAt}
              onChange={(e) => setQualVerifiedAt(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">核验依据与说明</span>
            <textarea
              rows={3}
              value={qualEvidence}
              onChange={(e) => setQualEvidence(e.target.value)}
              placeholder="如：查看籍贯证明 / 查验天津营业执照"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setEditingQual(null)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={updateQualMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {updateQualMutation.isPending ? '保存中...' : '保存核验'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 新增关联单位 / 切换主单位弹窗 */}
      <ModalDialog
        open={orgModalOpen}
        onOpenChange={setOrgModalOpen}
        title={orgRelationType === 'PRIMARY' ? '切换主单位' : '新增关联单位'}
        description={
          orgRelationType === 'PRIMARY'
            ? '切换主单位后，原主单位将自动转为关联单位保留；允许多位会员共用同一主单位。'
            : '支持搜索复用已有单位或直接录入新单位名称。'
        }
      >
        <form onSubmit={handleOrgSubmit} className="space-y-3 text-xs">
          {orgModalError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {orgModalError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">单位名称</span>
            <input
              type="text"
              required
              value={orgNameInput}
              onChange={(e) => {
                setOrgNameInput(e.target.value);
                setSelectedOrgId(null);
              }}
              placeholder="输入单位名称（输入 2 字以上自动搜索已有单位）"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          {selectedOrgId ? (
            <div className="flex items-center justify-between rounded-lg bg-bronze-soft border border-bronze/35 px-2.5 py-1.5 text-[11px] text-pine">
              <span>已选择已有单位：{orgNameInput}</span>
              <button
                type="button"
                onClick={() => setSelectedOrgId(null)}
                className="underline text-ink-muted"
              >
                清除
              </button>
            </div>
          ) : (orgSuggestQuery.data?.items ?? []).length > 0 ? (
            <div className="rounded-lg border border-warm-border bg-warm-paper/70 p-2 space-y-1">
              <div className="text-[11px] text-ink-muted">点击复用系统已有单位：</div>
              {(orgSuggestQuery.data?.items ?? []).map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => {
                    setSelectedOrgId(o.id);
                    setOrgNameInput(o.name);
                  }}
                  className="w-full text-left rounded px-2 py-1 text-[11px] bg-white hover:bg-bronze-soft border border-warm-border/70 truncate"
                >
                  {o.name}
                </button>
              ))}
            </div>
          ) : null}

          {!selectedOrgId ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-ink">单位类型</span>
                <select
                  value={orgUnitTypeInput}
                  onChange={(e) => setOrgUnitTypeInput(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="">暂不填写</option>
                  {activeUnitTypes.map((u) => (
                    <option key={u.code} value={u.code}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-ink">所属行业</span>
                <select
                  value={orgIndustryInput}
                  onChange={(e) => setOrgIndustryInput(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="">暂不填写</option>
                  {activeIndustries.map((ind) => (
                    <option key={ind.code} value={ind.code}>
                      {ind.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {!selectedOrgId ? (
            <label className="block space-y-1">
              <span className="font-medium text-ink">单位地址</span>
              <input
                type="text"
                value={orgAddressInput}
                onChange={(e) => setOrgAddressInput(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setOrgModalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={upsertOrgMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {upsertOrgMutation.isPending ? '提交中...' : '确认保存'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 新增单位联系人弹窗 */}
      <ModalDialog
        open={Boolean(contactOrgTarget)}
        onOpenChange={(open) => {
          if (!open) setContactOrgTarget(null);
        }}
        title="新增单位联系人"
        description={contactOrgTarget ? `单位：${contactOrgTarget.name}` : undefined}
      >
        <form onSubmit={handleContactSubmit} className="space-y-3 text-xs">
          {contactError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {contactError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              联系人姓名 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="text"
              required
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">联系角色</span>
              <select
                value={contactRole}
                onChange={(e) => setContactRole(e.target.value as ContactRelationRole)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                {CONTACT_RELATION_ROLES.filter((r) => r !== 'MEMBER_SELF').map((r) => (
                  <option key={r} value={r}>
                    {CONTACT_RELATION_ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-ink">性别</span>
              <select
                value={contactGender}
                onChange={(e) => setContactGender(e.target.value as Gender | '')}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              >
                <option value="">暂不填写</option>
                {GENDERS.map((g) => (
                  <option key={g} value={g}>
                    {GENDER_LABELS[g]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {canReadPhone ? (
            <label className="block space-y-1">
              <span className="font-medium text-ink">手机号</span>
              <input
                type="tel"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setContactOrgTarget(null)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={addContactMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {addContactMutation.isPending ? '保存中...' : '确认新增'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 上传 / 替换签批文件弹窗 */}
      <ModalDialog
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        title={detail?.currentApprovalFile ? '替换入会签批文件' : '上传入会签批文件'}
        description="仅支持真实 JPG、PNG 或 PDF 文件（≤ 10MB）。替换后历史签批文件将永久归档保留，不做物理删除。"
      >
        <form onSubmit={handleApprovalSubmit} className="space-y-3 text-xs">
          {approvalError ? (
            <div role="alert" className="rounded-lg bg-red-50 border border-status-overdue/30 px-3 py-2 text-status-overdue">
              {approvalError}
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              选择签批文件 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="file"
              accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
              onChange={(e) => setApprovalFile(e.target.files?.[0] ?? null)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink file:mr-2 file:rounded file:border-0 file:bg-warm-paper file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-pine"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">归档备注</span>
            <input
              type="text"
              value={approvalNote}
              onChange={(e) => setApprovalNote(e.target.value)}
              placeholder="如：理事长签字拍照版、补盖公章扫描版"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setApprovalOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={uploadApprovalMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {uploadApprovalMutation.isPending ? '上传中...' : '确认上传归档'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 维护单位资源标签弹窗 */}
      <ModalDialog
        open={Boolean(tagOrgTarget)}
        onOpenChange={(open) => {
          if (!open) setTagOrgTarget(null);
        }}
        title={tagOrgTarget ? `维护单位资源标签：${tagOrgTarget.name}` : '维护单位资源标签'}
        description="选择该单位具备的资源标签，便于在「来访与服务 → 企业资源筛查」与会员名册中快速匹配对接。"
      >
        <div className="space-y-3 text-xs">
          {tagModalError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {tagModalError}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {activeResourceTags.length === 0 ? (
              <div className="text-ink-muted">暂无启用的资源标签字典，请先在「规则配置」中维护。</div>
            ) : (
              activeResourceTags.map((tag) => {
                const checked = selectedTagCodes.includes(tag.code);
                return (
                  <button
                    key={tag.code}
                    type="button"
                    onClick={() => toggleTagSelection(tag.code)}
                    className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                      checked
                        ? 'border-pine bg-pine text-white'
                        : 'border-warm-border bg-warm-paper/60 text-ink hover:bg-warm-paper'
                    }`}
                  >
                    <Tag className="w-3 h-3" aria-hidden="true" />
                    {tag.label}
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setTagOrgTarget(null)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="button"
              disabled={updateOrgTagsMutation.isPending || !tagOrgTarget}
              onClick={() => {
                if (!tagOrgTarget) return;
                updateOrgTagsMutation.mutate({
                  orgId: tagOrgTarget.id,
                  tagCodes: selectedTagCodes,
                });
              }}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {updateOrgTagsMutation.isPending ? '保存中...' : '保存资源标签'}
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* 登记催缴沟通弹窗（仅 dues:comm_write 角色挂载，A10 手机端直达入口） */}
      {canWriteComm && commTarget ? (
        <RecordCommunicationDialog
          open={Boolean(commTarget)}
          onOpenChange={(open) => {
            if (!open) setCommTarget(null);
          }}
          assessmentId={commTarget.assessmentId}
          memberId={memberId}
          contextLabel={commTarget.contextLabel}
          onSuccess={(created) => {
            setBannerError(null);
            setBannerSuccess(
              `已登记催缴沟通（${created.commDate} · ${COMM_REPLY_TYPE_LABELS[created.replyType]}），业务时间线已同步更新`,
            );
          }}
        />
      ) : null}
    </AppShell>
  );
}
