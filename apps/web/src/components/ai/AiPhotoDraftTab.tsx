import {
  GENDER_LABELS,
  GENDERS,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type AiDraftDto,
  type AiDuplicateWarningDto,
  type AiMemberFromPhotoDraftPayload,
  type ConfirmMemberFromPhotoDraftRequest,
  type Gender,
  type StandardTitleCode,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  Camera,
  CheckCircle2,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  aiApi,
  ApiClientError,
  configApi,
  type ConfirmAiDraftResponseData,
} from '../../lib/api-client';
import { formatFileSize } from '../../lib/format';

interface AiPhotoDraftTabProps {
  activeDraft: AiDraftDto | null;
  onDraftLoaded: (draft: AiDraftDto | null) => void;
}

interface PhotoDraftReviewFormProps {
  draft: AiDraftDto;
  onConfirmed: (result: ConfirmAiDraftResponseData) => void;
  onDiscarded: () => void;
}

function getDuplicateWarningBadge(kind: AiDuplicateWarningDto['kind']): {
  label: string;
  className: string;
} {
  switch (kind) {
    case 'SAME_PERSON_NAME':
      return {
        label: '同名会员预警',
        className: 'bg-red-50 text-status-overdue border-status-overdue/35',
      };
    case 'EXACT_ORG_MATCH':
      return {
        label: '完全同名单位',
        className: 'bg-amber-50 text-status-deferred border-amber-300',
      };
    case 'SUSPECTED_DUPLICATE_ORG':
    default:
      return {
        label: '相似单位预警',
        className: 'bg-bronze-soft text-bronze border-bronze/40',
      };
  }
}

function PhotoDraftReviewForm({ draft, onConfirmed, onDiscarded }: PhotoDraftReviewFormProps) {
  const queryClient = useQueryClient();
  const payload = draft.payload as AiMemberFromPhotoDraftPayload;

  const dictQuery = useQuery({
    queryKey: ['config-dictionaries'],
    queryFn: () => configApi.getDictionaries(),
  });

  const [personName, setPersonName] = useState(payload.personName ?? '');
  const [gender, setGender] = useState<Gender | ''>(payload.gender ?? '');
  const [phone, setPhone] = useState(payload.phone ?? '');
  const [titleCode, setTitleCode] = useState<StandardTitleCode | ''>(payload.titleCode ?? '');
  const [primaryOrgName, setPrimaryOrgName] = useState(payload.primaryOrgName ?? '');
  const [unitTypeCode, setUnitTypeCode] = useState(payload.primaryOrgUnitTypeCode ?? '');
  const [industryCode, setIndustryCode] = useState(payload.primaryOrgIndustryCode ?? '');
  const [rawIndustryText, setRawIndustryText] = useState(payload.primaryOrgRawIndustryText ?? '');
  const [primaryOrgAddress, setPrimaryOrgAddress] = useState(payload.primaryOrgAddress ?? '');
  const [joinedAt, setJoinedAt] = useState(payload.joinedAt ?? '');
  const [approvedAt, setApprovedAt] = useState(payload.approvedAt ?? '');
  const [archiveNo, setArchiveNo] = useState(payload.archiveNo ?? '');
  const [remark, setRemark] = useState(payload.remark ?? '');
  // DEC-22: 默认勾选同时将原申请表照片归档为首份获批签批文件
  const [attachApprovalFile, setAttachApprovalFile] = useState<boolean>(
    payload.attachApprovalFileByDefault ?? true,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState<boolean>(false);

  const confirmMutation = useMutation({
    mutationFn: () => {
      // 严格仅提交白名单建档字段，物理杜绝任何禁收敏感字段（DEC-11 & DEC-22）
      const requestBody: ConfirmMemberFromPhotoDraftRequest = {
        draftType: 'MEMBER_FROM_PHOTO',
        personName: personName.trim(),
        gender: gender || null,
        phone: phone.trim() || null,
        archiveNo: archiveNo.trim() || null,
        joinedAt: joinedAt || null,
        approvedAt: approvedAt || null,
        remark: remark.trim() || null,
        titleCode: titleCode || null,
        titleStartedAt: null,
        primaryOrgId: null,
        primaryOrgName: primaryOrgName.trim(),
        primaryOrgUnitTypeCode: unitTypeCode || null,
        primaryOrgIndustryCode: industryCode || null,
        primaryOrgRawIndustryText: rawIndustryText.trim() || null,
        primaryOrgAddress: primaryOrgAddress.trim() || null,
        primaryOrgRemark: payload.primaryOrgRemark ?? null,
        attachApprovalFile,
        approvalFileNote: null,
      };
      return aiApi.confirmDraft(draft.id, requestBody);
    },
    onSuccess: async (result) => {
      setFormError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-drafts'] }),
        queryClient.invalidateQueries({ queryKey: ['members'] }),
      ]);
      onConfirmed(result);
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : '确认建档失败');
    },
  });

  const discardMutation = useMutation({
    mutationFn: () => aiApi.discardDraft(draft.id, {}),
    onSuccess: async () => {
      setFormError(null);
      await queryClient.invalidateQueries({ queryKey: ['ai-drafts'] });
      onDiscarded();
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : '放弃草稿失败');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!personName.trim()) {
      setFormError('请填写会员姓名');
      return;
    }
    if (!primaryOrgName.trim()) {
      setFormError('请填写主单位名称');
      return;
    }
    setFormError(null);
    confirmMutation.mutate();
  };

  const activeUnitTypes = (dictQuery.data?.unitTypes ?? []).filter((d) => d.isActive);
  const activeIndustries = (dictQuery.data?.industries ?? []).filter((d) => d.isActive);

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="ai-photo-draft-form"
      className="rounded-xl border border-pine/25 bg-white p-4 space-y-4 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warm-border pb-3">
        <div>
          <h3 className="text-sm font-semibold text-pine">核对申请表建档草稿</h3>
          <p className="text-[11px] text-ink-muted">
            请对照申请表原图核对并补全会员信息，确认无误后点击「确认建档」正式写入会员档案。
          </p>
        </div>
        <span className="inline-flex items-center rounded-full border border-bronze/40 bg-bronze-soft px-2.5 py-0.5 text-[11px] font-medium text-bronze">
          待人工确认（尚未建档）
        </span>
      </div>

      {/* 重名 / 相似单位预警卡片 */}
      {payload.duplicateWarnings.length > 0 ? (
        <div
          role="alert"
          data-testid="ai-duplicate-warnings"
          className="rounded-xl border border-status-overdue/35 bg-red-50/85 p-3.5 space-y-2 text-xs"
        >
          <div className="flex items-center gap-1.5 font-semibold text-status-overdue">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            防重复建档预警（检测到同名会员或相似单位，请核对后再决定是否新建）
          </div>
          <div className="space-y-2">
            {payload.duplicateWarnings.map((warn, idx) => {
              const badge = getDuplicateWarningBadge(warn.kind);
              return (
                <div
                  key={`${warn.kind}-${idx}`}
                  className="rounded-lg border border-warm-border bg-white p-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5 min-w-0">
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                    <div className="text-ink break-words">{warn.message}</div>
                  </div>
                  {warn.existingMemberId ? (
                    <Link
                      to={`/members/${warn.existingMemberId}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-pine/30 bg-warm-paper px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-bronze-soft shrink-0"
                    >
                      查看已有会员档案
                      <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 字段过滤/待补提示 */}
      {draft.warnings.length > 0 ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-1 text-xs text-status-deferred">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            识别与合规核对提示
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {draft.warnings.map((w, idx) => (
              <li key={idx} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {formError ? (
        <div
          role="alert"
          className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue"
        >
          {formError}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
        {/* 原申请表照片预览 */}
        {draft.sourceAttachmentUrl ? (
          <div className="lg:col-span-4 space-y-2 min-w-0">
            <div className="text-xs font-medium text-ink">原获批申请表照片预览</div>
            <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-2 flex items-center justify-center overflow-hidden">
              <img
                src={draft.sourceAttachmentUrl}
                alt="获批入会申请表照片预览"
                className="max-h-72 w-auto max-w-full rounded-lg object-contain"
              />
            </div>
          </div>
        ) : null}

        {/* 可编辑建档表单 */}
        <div
          className={`${draft.sourceAttachmentUrl ? 'lg:col-span-8' : 'lg:col-span-12'} space-y-3 min-w-0`}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                会员姓名 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="text"
                required
                value={personName}
                onChange={(e) => setPersonName(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">性别</span>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender | '')}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              >
                <option value="">暂未填写</option>
                {GENDERS.map((g) => (
                  <option key={g} value={g}>
                    {GENDER_LABELS[g]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">手机号</span>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="11 位中国大陆手机号（可选）"
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">在任职务（6 档标准白名单）</span>
              <select
                value={titleCode}
                onChange={(e) => setTitleCode(e.target.value as StandardTitleCode | '')}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              >
                <option value="">暂无在任职务</option>
                {STANDARD_TITLE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {STANDARD_TITLE_LABELS[code]}
                  </option>
                ))}
              </select>
              {payload.rawTitleText && !titleCode ? (
                <span className="text-[11px] text-status-deferred">
                  原表识别职务文本：{payload.rawTitleText}（请人工核定标准职务）
                </span>
              ) : null}
            </label>

            <label className="sm:col-span-2 block space-y-1">
              <span className="font-medium text-ink">
                主单位名称 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="text"
                required
                value={primaryOrgName}
                onChange={(e) => setPrimaryOrgName(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">单位类型</span>
              <select
                value={unitTypeCode}
                onChange={(e) => setUnitTypeCode(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              >
                <option value="">暂未指定</option>
                {activeUnitTypes.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">所属行业</span>
              <select
                value={industryCode}
                onChange={(e) => setIndustryCode(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              >
                <option value="">暂未归类</option>
                {activeIndustries.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">行业原文（选填）</span>
              <input
                type="text"
                value={rawIndustryText}
                onChange={(e) => setRawIndustryText(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">档案编号</span>
              <input
                type="text"
                value={archiveNo}
                onChange={(e) => setArchiveNo(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="sm:col-span-2 block space-y-1">
              <span className="font-medium text-ink">主单位地址</span>
              <input
                type="text"
                value={primaryOrgAddress}
                onChange={(e) => setPrimaryOrgAddress(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">入会日期</span>
              <input
                type="date"
                value={joinedAt}
                onChange={(e) => setJoinedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">审批日期</span>
              <input
                type="date"
                value={approvedAt}
                onChange={(e) => setApprovedAt(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>

            <label className="sm:col-span-2 block space-y-1">
              <span className="font-medium text-ink">备注</span>
              <textarea
                rows={2}
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
              />
            </label>
          </div>

          <label className="flex items-start gap-2 rounded-lg border border-pine/25 bg-warm-paper/60 p-3 cursor-pointer text-xs">
            <input
              type="checkbox"
              checked={attachApprovalFile}
              onChange={(e) => setAttachApprovalFile(e.target.checked)}
              className="mt-0.5 accent-pine shrink-0"
            />
            <span className="text-ink">
              同时将本照片归档为该会员首份获批签批文件（DEC-22，默认勾选）
            </span>
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-warm-border">
        {confirmingDiscard ? (
          <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-status-overdue/35 bg-red-50 px-3 py-1.5">
            <span className="text-xs font-medium text-status-overdue">
              放弃后将删除未归档草稿原图且不可恢复，确认放弃？
            </span>
            <button
              type="button"
              disabled={discardMutation.isPending || confirmMutation.isPending}
              onClick={() => discardMutation.mutate()}
              className="rounded-md bg-status-overdue px-2.5 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {discardMutation.isPending ? '放弃中...' : '确认放弃'}
            </button>
            <button
              type="button"
              disabled={discardMutation.isPending || confirmMutation.isPending}
              onClick={() => setConfirmingDiscard(false)}
              className="rounded-md border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink disabled:opacity-50"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={discardMutation.isPending || confirmMutation.isPending}
            onClick={() => setConfirmingDiscard(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink-muted hover:text-status-overdue hover:border-status-overdue/40 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            放弃草稿
          </button>
        )}
        <button
          type="submit"
          disabled={confirmMutation.isPending || discardMutation.isPending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50"
        >
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          {confirmMutation.isPending ? '建档中...' : '确认建档'}
        </button>
      </div>
    </form>
  );
}

export function AiPhotoDraftTab({ activeDraft, onDraftLoaded }: AiPhotoDraftTabProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [confirmedResult, setConfirmedResult] = useState<ConfirmAiDraftResponseData | null>(null);

  const uploadMutation = useMutation({
    mutationFn: (file: File) => aiApi.createMemberFromPhotoDraft(file),
    onSuccess: async (draft) => {
      setUploadError(null);
      setConfirmedResult(null);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onDraftLoaded(draft);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-drafts'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-status'] }),
      ]);
    },
    onError: (err) => {
      if (err instanceof ApiClientError) {
        if (err.code === 'AI_ID_CARD_REJECTED') {
          setUploadError(
            `已拒收该图片：${err.message || '检测到疑似居民身份证照片，严禁识别或上传身份证复印件。'}`,
          );
        } else {
          setUploadError(err.message);
        }
      } else {
        setUploadError('识别申请表照片失败，请重试');
      }
      void queryClient.invalidateQueries({ queryKey: ['ai-status'] });
    },
  });

  const handleUploadSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadError('请先选择一张获批入会申请表照片（JPG / PNG）');
      return;
    }
    setUploadError(null);
    uploadMutation.mutate(selectedFile);
  };

  return (
    <div className="space-y-4 min-w-0">
      {/* 严禁身份证红线提示 */}
      <div className="rounded-xl border border-status-overdue/35 bg-red-50/80 p-3.5 text-xs text-ink flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-status-overdue shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-0.5 min-w-0">
          <div className="font-semibold text-status-overdue">个人信息最小化合规红线（DEC-22）</div>
          <p className="break-words">
            仅支持上传获批入会申请表照片（JPG / PNG，单张不超过 10MB），
            <strong className="text-status-overdue">严禁上传居民身份证正反面或复印件</strong>
            。系统将在落盘前自动拦截身份证照片并直接丢弃，且自动剥离身份证号、政治面貌、学历等禁收字段。
          </p>
        </div>
      </div>

      <form
        onSubmit={handleUploadSubmit}
        className="rounded-xl border border-warm-border bg-warm-paper/40 p-4 space-y-3 min-w-0"
      >
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-pine">获批入会申请表拍照提取建档草稿</h2>
          <p className="text-xs text-ink-muted">
            手机端可直接选择拍照或相册上传，识别完成后请人工核对重名预警及字段再确认建档。
          </p>
        </div>

        {uploadError ? (
          <div
            role="alert"
            className="rounded-lg border border-status-overdue/35 bg-red-50 px-3 py-2 text-xs text-status-overdue break-words"
          >
            {uploadError}
          </div>
        ) : null}

        <div className="rounded-xl border border-dashed border-pine/30 bg-white p-4 space-y-2.5">
          <label className="block space-y-1.5 text-xs">
            <span className="font-medium text-pine inline-flex items-center gap-1.5">
              <Camera className="w-4 h-4 text-bronze" aria-hidden="true" />
              选择获批入会申请表照片（JPG / PNG）
            </span>
            <input
              ref={fileInputRef}
              type="file"
              aria-label="选择获批入会申请表照片"
              accept="image/jpeg,image/png"
              onChange={(e) => {
                setUploadError(null);
                setSelectedFile(e.target.files?.[0] ?? null);
              }}
              className="block w-full text-xs text-ink file:mr-3 file:rounded-lg file:border-0 file:bg-pine file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white hover:file:bg-pine-hover"
            />
          </label>

          {selectedFile ? (
            <div className="text-[11px] text-ink-muted break-all">
              已选文件：{selectedFile.name}（{formatFileSize(selectedFile.size)}）
            </div>
          ) : null}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={uploadMutation.isPending || !selectedFile}
            className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
            {uploadMutation.isPending ? '识别提取中...' : '识别并生成建档草稿'}
          </button>
        </div>
      </form>

      {confirmedResult ? (
        <div
          role="status"
          className="rounded-xl border border-status-paid/35 bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2 text-status-paid font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>会员档案已正式创建成功，相关记录已写入审计日志。</span>
          </div>
          <Link
            to={confirmedResult.redirectPath}
            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
          >
            查看新建会员档案
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>
      ) : null}

      {activeDraft &&
      activeDraft.draftType === 'MEMBER_FROM_PHOTO' &&
      activeDraft.status === 'DRAFT' ? (
        <PhotoDraftReviewForm
          key={activeDraft.id}
          draft={activeDraft}
          onConfirmed={(result) => {
            setConfirmedResult(result);
            onDraftLoaded(null);
          }}
          onDiscarded={() => {
            onDraftLoaded(null);
          }}
        />
      ) : null}
    </div>
  );
}
