import type {
  ImportBatchDetailDto,
  ImportDecisionAction,
  ImportRowClassification,
  ImportRowDecisionItem,
  ImportRowDto,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  History,
  Save,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, importsApi } from '../lib/api-client';
import { formatBeijingDateTime } from '../lib/format';

type RowFilterTab = 'ALL' | 'PENDING_DECISION' | 'ERROR' | 'READY_CREATE' | 'EXISTING_MEMBER_UPDATE';
type HistoryModalFilter = 'ALL' | 'ERROR' | 'SKIPPED';

interface DuplicateFileConflictInfo {
  message: string;
  existingBatchId: string | null;
  filename: string | null;
  confirmedAt: string | null;
  confirmedByDisplayName: string | null;
}

function encodeDecisionChoice(row: ImportRowDto): string {
  if (!row.decisionAction) {
    return '';
  }
  if (row.decisionAction === 'USE_EXISTING_ORG') {
    if (row.decisionPayload?.targetOrgId) {
      return `USE_EXISTING_ORG|ORG|${row.decisionPayload.targetOrgId}`;
    }
    if (row.decisionPayload?.targetRowNo) {
      return `USE_EXISTING_ORG|ROW|${row.decisionPayload.targetRowNo}`;
    }
  }
  if (row.decisionAction === 'ATTACH_AS_AFFILIATED_ORG') {
    if (row.decisionPayload?.targetMemberId) {
      return `ATTACH_AS_AFFILIATED_ORG|MEMBER|${row.decisionPayload.targetMemberId}`;
    }
    if (row.decisionPayload?.targetRowNo) {
      return `ATTACH_AS_AFFILIATED_ORG|ROW|${row.decisionPayload.targetRowNo}`;
    }
  }
  return row.decisionAction;
}

function decodeDecisionChoice(rowNo: number, encoded: string): ImportRowDecisionItem | null {
  if (!encoded) {
    return null;
  }
  const parts = encoded.split('|');
  const action = parts[0] as ImportDecisionAction;

  if (action === 'USE_EXISTING_ORG') {
    if (parts[1] === 'ORG' && parts[2]) {
      return { rowNo, action, targetOrgId: parts[2] };
    }
    if (parts[1] === 'ROW' && parts[2]) {
      return { rowNo, action, targetRowNo: Number(parts[2]) };
    }
    return null;
  }

  if (action === 'ATTACH_AS_AFFILIATED_ORG') {
    if (parts[1] === 'MEMBER' && parts[2]) {
      return { rowNo, action, targetMemberId: parts[2] };
    }
    if (parts[1] === 'ROW' && parts[2]) {
      return { rowNo, action, targetRowNo: Number(parts[2]) };
    }
    return null;
  }

  return { rowNo, action };
}

function getClassificationBadgeClass(classification: ImportRowClassification): string {
  switch (classification) {
    case 'READY_CREATE':
      return 'bg-emerald-50 text-status-paid border-emerald-200';
    case 'EXISTING_MEMBER_UPDATE':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'SUSPECTED_DUPLICATE_ORG':
    case 'SUSPECTED_SAME_PERSON':
      return 'bg-amber-50 text-status-deferred border-amber-200';
    case 'INTRA_FILE_DUPLICATE':
      return 'bg-slate-100 text-status-pending border-slate-200';
    case 'ERROR':
      return 'bg-red-50 text-status-overdue border-red-200';
  }
}

function renderConflictDescription(row: ImportRowDto): string {
  if (row.classification === 'ERROR') {
    return row.errorReason ?? '数据校验不通过';
  }
  if (row.classification === 'INTRA_FILE_DUPLICATE') {
    return `与本文件第 ${row.conflictDetails?.intraFileDuplicateOfRowNo ?? '?'} 行完全重复（姓名与主单位一致），不可重复建档`;
  }
  if (row.classification === 'EXISTING_MEMBER_UPDATE') {
    const changes = row.conflictDetails?.existingMemberUpdate?.proposedChanges ?? [];
    if (changes.length === 0) {
      return '与系统已有会籍一致，本次无字段差异';
    }
    return changes
      .map((c) => `${c.fieldLabel}：${c.before ?? '空'} → ${c.after ?? '空'}`)
      .join('；');
  }
  if (row.classification === 'SUSPECTED_DUPLICATE_ORG') {
    const candidates = row.conflictDetails?.matchedOrgCandidates ?? [];
    return candidates
      .map((c) => {
        const reasonText = c.reason === 'CORE_EQUAL' ? '去后缀一致' : '名称核心包含';
        const srcText = c.source === 'BATCH_ROW' ? `本批第 ${c.rowNo} 行` : '库内已有单位';
        return `疑似与${srcText}「${c.name}」重复（${reasonText}）`;
      })
      .join('；');
  }
  if (row.classification === 'SUSPECTED_SAME_PERSON') {
    const candidates = row.conflictDetails?.matchedMemberCandidates ?? [];
    return candidates
      .map((c) => {
        const srcText = c.source === 'BATCH_ROW' ? `本批第 ${c.rowNo} 行` : '库内已有会员';
        return `与${srcText}「${c.personName}」（主单位：${c.primaryOrgName}）同名不同单位`;
      })
      .join('；');
  }
  if (row.conflictDetails?.exactMatchedOrg) {
    const em = row.conflictDetails.exactMatchedOrg;
    return em.source === 'BATCH_ROW'
      ? `将复用本批第 ${em.rowNo} 行单位「${em.name}」`
      : `将自动复用库内已有单位「${em.name}」`;
  }
  return '可直接新建会员档案';
}

function buildDecisionOptions(row: ImportRowDto): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = [];

  if (row.classification === 'INTRA_FILE_DUPLICATE') {
    options.push({ value: 'SKIP', label: '跳过此重复行（不可重复建档）' });
    return options;
  }

  if (row.classification === 'EXISTING_MEMBER_UPDATE') {
    options.push({ value: 'APPLY_UPDATE', label: '更新已有会籍（应用拟变更字段）' });
    options.push({ value: 'SKIP', label: '跳过此行（保留库内原数据）' });
    return options;
  }

  if (row.classification === 'SUSPECTED_DUPLICATE_ORG') {
    const candidates = row.conflictDetails?.matchedOrgCandidates ?? [];
    for (const c of candidates) {
      if (c.source === 'DATABASE' && c.orgId) {
        options.push({
          value: `USE_EXISTING_ORG|ORG|${c.orgId}`,
          label: `归属已有单位：${c.name}（库内）`,
        });
      } else if (c.source === 'BATCH_ROW' && c.rowNo) {
        options.push({
          value: `USE_EXISTING_ORG|ROW|${c.rowNo}`,
          label: `归属已有单位：${c.name}（本批第 ${c.rowNo} 行）`,
        });
      }
    }
    options.push({ value: 'CREATE_NEW_ORG', label: '新建独立单位（不合并）' });
    options.push({ value: 'SKIP', label: '跳过此行' });
    return options;
  }

  if (row.classification === 'SUSPECTED_SAME_PERSON') {
    const candidates = row.conflictDetails?.matchedMemberCandidates ?? [];
    for (const c of candidates) {
      if (c.source === 'DATABASE' && c.memberId) {
        options.push({
          value: `ATTACH_AS_AFFILIATED_ORG|MEMBER|${c.memberId}`,
          label: `是同一人（挂为「${c.personName} / ${c.primaryOrgName}」的关联单位）`,
        });
      } else if (c.source === 'BATCH_ROW' && c.rowNo) {
        options.push({
          value: `ATTACH_AS_AFFILIATED_ORG|ROW|${c.rowNo}`,
          label: `是同一人（挂为本批第 ${c.rowNo} 行「${c.personName}」的关联单位）`,
        });
      }
    }
    options.push({ value: 'CREATE_NEW_MEMBER', label: '不是同一人（新建独立会籍）' });
    options.push({ value: 'SKIP', label: '跳过此行' });
    return options;
  }

  return options;
}

function buildDraftMapFromBatch(batch: ImportBatchDetailDto): Record<number, string> {
  const map: Record<number, string> = {};
  for (const row of batch.rows) {
    if (row.needsDecision) {
      map[row.rowNo] = encodeDecisionChoice(row);
    }
  }
  return map;
}

export function ImportsPage() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [activeBatch, setActiveBatch] = useState<ImportBatchDetailDto | null>(null);
  const [decisionDrafts, setDecisionDrafts] = useState<Record<number, string>>({});
  const [activeTab, setActiveTab] = useState<RowFilterTab>('ALL');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [duplicateConflict, setDuplicateConflict] = useState<DuplicateFileConflictInfo | null>(
    null,
  );

  // 历史批次原始行查看弹窗
  const [historyModalBatch, setHistoryModalBatch] = useState<ImportBatchDetailDto | null>(null);
  const [historyModalFilter, setHistoryModalFilter] = useState<HistoryModalFilter>('ALL');

  const historyQuery = useQuery({
    queryKey: ['imports', 'batches'],
    queryFn: () => importsApi.list({ page: 1, pageSize: 20 }),
  });

  const previewMutation = useMutation({
    mutationFn: (file: File) => importsApi.preview(file),
    onSuccess: (data) => {
      setActiveBatch(data);
      setDecisionDrafts(buildDraftMapFromBatch(data));
      setActiveTab(data.summary.pendingDecisionCount > 0 ? 'PENDING_DECISION' : 'ALL');
      setDuplicateConflict(null);
      setErrorMessage(null);
      setStatusMessage(
        `已完成预检：共解析 ${data.summary.totalDataRows} 条非空数据行（跳过空行 ${data.summary.skippedBlankCount} 行）。`,
      );
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setSelectedFile(null);
      void queryClient.invalidateQueries({ queryKey: ['imports', 'batches'] });
    },
    onError: (err) => {
      setStatusMessage(null);
      if (err instanceof ApiClientError && err.code === 'DUPLICATE_IMPORT_FILE') {
        const d = err.details ?? {};
        setDuplicateConflict({
          message: err.message,
          existingBatchId: typeof d.existingBatchId === 'string' ? d.existingBatchId : null,
          filename: typeof d.filename === 'string' ? d.filename : null,
          confirmedAt: typeof d.confirmedAt === 'string' ? d.confirmedAt : null,
          confirmedByDisplayName:
            typeof d.confirmedByDisplayName === 'string' ? d.confirmedByDisplayName : null,
        });
        setErrorMessage(null);
      } else {
        setDuplicateConflict(null);
        setErrorMessage(err instanceof Error ? err.message : '上传预检失败，请检查文件格式后重试');
      }
    },
  });

  const saveDecisionsMutation = useMutation({
    mutationFn: (params: { batchId: string; decisions: ImportRowDecisionItem[] }) =>
      importsApi.saveDecisions(params.batchId, { decisions: params.decisions }),
    onSuccess: (updated) => {
      setActiveBatch(updated);
      setDecisionDrafts(buildDraftMapFromBatch(updated));
      setErrorMessage(null);
      setStatusMessage(
        updated.summary.pendingDecisionCount === 0
          ? '全部待裁决行已保存，现在可以点击「确认导入」执行一次性入库。'
          : `已保存裁决决定，尚余 ${updated.summary.pendingDecisionCount} 条待裁决行。`,
      );
      void queryClient.invalidateQueries({ queryKey: ['imports', 'batches'] });
    },
    onError: (err) => {
      setStatusMessage(null);
      setErrorMessage(err instanceof Error ? err.message : '保存裁决决定失败');
    },
  });

  const confirmMutation = useMutation({
    mutationFn: (batchId: string) => importsApi.confirm(batchId),
    onSuccess: (confirmed) => {
      setActiveBatch(confirmed);
      setDecisionDrafts(buildDraftMapFromBatch(confirmed));
      setActiveTab('ALL');
      setErrorMessage(null);
      const cr = confirmed.summary.confirmResult;
      setStatusMessage(
        cr
          ? `导入已事务确认完成：新建会员 ${cr.createdMembersCount} 名，更新 ${cr.updatedMembersCount} 名，挂接关联单位 ${cr.attachedAffiliatedOrgCount} 家，跳过 ${cr.skippedCount + cr.errorSkippedCount} 行。`
          : '导入已事务确认完成。',
      );
      void queryClient.invalidateQueries({ queryKey: ['imports', 'batches'] });
      void queryClient.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err) => {
      setStatusMessage(null);
      setErrorMessage(err instanceof Error ? err.message : '确认导入失败');
    },
  });

  const loadBatchMutation = useMutation({
    mutationFn: (params: { batchId: string; mode: 'WORKSPACE' | 'MODAL' }) =>
      importsApi.get(params.batchId).then((data) => ({ data, mode: params.mode })),
    onSuccess: ({ data, mode }) => {
      if (mode === 'MODAL') {
        setHistoryModalBatch(data);
        setHistoryModalFilter('ALL');
      } else {
        setActiveBatch(data);
        setDecisionDrafts(buildDraftMapFromBatch(data));
        setActiveTab(data.summary.pendingDecisionCount > 0 ? 'PENDING_DECISION' : 'ALL');
        setDuplicateConflict(null);
        setErrorMessage(null);
      }
    },
    onError: (err) => {
      setErrorMessage(err instanceof Error ? err.message : '加载导入批次详情失败');
    },
  });

  const { dirtyDecisions, unselectedCount, hasUnsavedChanges } = useMemo(() => {
    if (!activeBatch || activeBatch.status !== 'PREVIEWED') {
      return { dirtyDecisions: [] as ImportRowDecisionItem[], unselectedCount: 0, hasUnsavedChanges: false };
    }
    const dirty: ImportRowDecisionItem[] = [];
    let unselected = 0;

    for (const row of activeBatch.rows) {
      if (!row.needsDecision) {
        continue;
      }
      const savedEncoded = encodeDecisionChoice(row);
      const draftEncoded = decisionDrafts[row.rowNo] ?? '';
      if (!draftEncoded) {
        unselected += 1;
      }
      if (draftEncoded && draftEncoded !== savedEncoded) {
        const decoded = decodeDecisionChoice(row.rowNo, draftEncoded);
        if (decoded) {
          dirty.push(decoded);
        }
      }
    }

    return {
      dirtyDecisions: dirty,
      unselectedCount: unselected,
      hasUnsavedChanges: dirty.length > 0,
    };
  }, [activeBatch, decisionDrafts]);

  const filteredRows = useMemo(() => {
    if (!activeBatch) {
      return [];
    }
    switch (activeTab) {
      case 'PENDING_DECISION':
        return activeBatch.rows.filter((r) => r.needsDecision);
      case 'ERROR':
        return activeBatch.rows.filter((r) => r.classification === 'ERROR');
      case 'READY_CREATE':
        return activeBatch.rows.filter((r) => r.classification === 'READY_CREATE');
      case 'EXISTING_MEMBER_UPDATE':
        return activeBatch.rows.filter((r) => r.classification === 'EXISTING_MEMBER_UPDATE');
      default:
        return activeBatch.rows;
    }
  }, [activeBatch, activeTab]);

  const historyModalRows = useMemo(() => {
    if (!historyModalBatch) {
      return [];
    }
    if (historyModalFilter === 'ERROR') {
      return historyModalBatch.rows.filter((r) => r.classification === 'ERROR');
    }
    if (historyModalFilter === 'SKIPPED') {
      return historyModalBatch.rows.filter(
        (r) => r.resultStatus === 'SKIPPED' || r.resultStatus === 'ERROR_SKIPPED',
      );
    }
    return historyModalBatch.rows;
  }, [historyModalBatch, historyModalFilter]);

  const handleUploadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMessage('请先选择一个 .xlsx 格式的会员名单文件');
      return;
    }
    previewMutation.mutate(selectedFile);
  };

  const handleSaveDecisions = () => {
    if (!activeBatch || dirtyDecisions.length === 0) {
      return;
    }
    saveDecisionsMutation.mutate({
      batchId: activeBatch.id,
      decisions: dirtyDecisions,
    });
  };

  const handleConfirmBatch = () => {
    if (!activeBatch) {
      return;
    }
    confirmMutation.mutate(activeBatch.id);
  };

  const canConfirm =
    activeBatch !== null &&
    activeBatch.status === 'PREVIEWED' &&
    activeBatch.summary.pendingDecisionCount === 0 &&
    !hasUnsavedChanges &&
    !saveDecisionsMutation.isPending &&
    !confirmMutation.isPending;

  const currentStep = !activeBatch ? 1 : activeBatch.status === 'CONFIRMED' ? 3 : 2;

  return (
    <AppShell
      title="会员名单导入"
      subtitle="Excel 两步预检导入 · 敏感列自动屏蔽 · 冲突人工裁决 · 单事务入库"
    >
      <div className="space-y-5">
        {/* 步骤条 */}
        <div className="rounded-xl border border-warm-border bg-warm-card px-4 py-3 shadow-xs">
          <ol className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            {[
              { step: 1, label: '步骤一：上传 .xlsx 预检', desc: '校验真实格式、指纹查重与敏感列屏蔽' },
              { step: 2, label: '步骤二：核对与人工裁决', desc: '逐条处理重复行、疑似重复单位与同名人员' },
              { step: 3, label: '步骤三：事务确认入库', desc: '全量裁决后一次性生效，失败自动回滚' },
            ].map((item) => {
              const active = currentStep === item.step;
              const done = currentStep > item.step;
              return (
                <li
                  key={item.step}
                  className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 ${
                    active
                      ? 'border-pine bg-pine/5 text-pine'
                      : done
                        ? 'border-emerald-200 bg-emerald-50/50 text-status-paid'
                        : 'border-warm-border bg-warm-paper/40 text-ink-muted'
                  }`}
                >
                  <span
                    className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                      active
                        ? 'bg-pine text-white'
                        : done
                          ? 'bg-status-paid text-white'
                          : 'bg-warm-border text-ink'
                    }`}
                  >
                    {item.step}
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold">{item.label}</div>
                    <div className="mt-0.5 text-[11px] opacity-85">{item.desc}</div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>

        {/* 上传预检卡片 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-5 shadow-xs">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-lg bg-pine/10 border border-pine/20 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5 text-pine" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-pine">上传会员名单工作簿（.xlsx）</h2>
              <p className="mt-1 text-xs text-ink-muted leading-relaxed">
                仅支持真实 <code className="font-mono">.xlsx</code> 文件（单个 ≤ 10MB，最多 5000 行），默认读取首个工作表第一行为表头。
                若表头包含「身份证 / 证件 / 手机 / 电话」，系统将自动忽略这些列且绝不读取或落库。
              </p>

              <form onSubmit={handleUploadSubmit} className="mt-4 flex flex-col sm:flex-row gap-3 sm:items-center">
                <label className="sr-only" htmlFor="import-xlsx-input">
                  选择 Excel 名单文件
                </label>
                <input
                  id="import-xlsx-input"
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSelectedFile(f);
                    setErrorMessage(null);
                    setDuplicateConflict(null);
                  }}
                  className="block w-full sm:max-w-md text-xs text-ink file:mr-3 file:rounded-lg file:border file:border-warm-border file:bg-warm-paper file:px-3 file:py-2 file:text-xs file:font-medium file:text-pine hover:file:bg-bronze-soft cursor-pointer"
                />
                <button
                  type="submit"
                  disabled={!selectedFile || previewMutation.isPending}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{previewMutation.isPending ? '正在预检解析...' : '上传并预检'}</span>
                </button>
              </form>
            </div>
          </div>

          {/* 重复文件指纹冲突提示 */}
          {duplicateConflict ? (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-status-deferred shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="font-semibold">检测到重复文件，已拦截重复导入</div>
                  <p className="mt-1 leading-relaxed">{duplicateConflict.message}</p>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-amber-900">
                    {duplicateConflict.filename ? (
                      <span>历史文件名：{duplicateConflict.filename}</span>
                    ) : null}
                    {duplicateConflict.confirmedByDisplayName ? (
                      <span>确认经办人：{duplicateConflict.confirmedByDisplayName}</span>
                    ) : null}
                    {duplicateConflict.confirmedAt ? (
                      <span>确认时间：{formatBeijingDateTime(duplicateConflict.confirmedAt)}</span>
                    ) : null}
                  </div>
                  {duplicateConflict.existingBatchId ? (
                    <button
                      type="button"
                      onClick={() =>
                        loadBatchMutation.mutate({
                          batchId: duplicateConflict.existingBatchId!,
                          mode: 'MODAL',
                        })
                      }
                      className="mt-2.5 inline-flex items-center gap-1 rounded-md border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>查看该历史导入批次</span>
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {/* 常规错误提示 */}
          {errorMessage ? (
            <div
              role="alert"
              className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-status-overdue"
            >
              {errorMessage}
            </div>
          ) : null}

          {/* 操作状态反馈 */}
          {statusMessage ? (
            <div
              role="status"
              className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-status-paid"
            >
              {statusMessage}
            </div>
          ) : null}
        </section>

        {/* 当前预检 / 确认结果工作区 */}
        {activeBatch ? (
          <section className="rounded-xl border border-warm-border bg-warm-card p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-warm-border">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-pine truncate">
                    {activeBatch.filename}
                  </h2>
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                      activeBatch.status === 'CONFIRMED'
                        ? 'bg-emerald-50 text-status-paid border-emerald-200'
                        : 'bg-bronze-soft text-bronze border-bronze/35'
                    }`}
                  >
                    {activeBatch.statusLabel}
                  </span>
                </div>
                <p className="mt-1 text-xs text-ink-muted">
                  上传人：{activeBatch.createdByDisplayName} · 预检时间：
                  {formatBeijingDateTime(activeBatch.createdAt)}
                  {activeBatch.confirmedAt
                    ? ` · 确认人：${activeBatch.confirmedByDisplayName ?? '—'} · 确认时间：${formatBeijingDateTime(activeBatch.confirmedAt)}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveBatch(null)}
                className="self-start sm:self-auto rounded-lg border border-warm-border px-3 py-1.5 text-xs text-ink-muted hover:bg-warm-paper"
              >
                收起当前批次
              </button>
            </div>

            {/* 敏感列脱敏醒目告警横幅 */}
            {activeBatch.sensitiveWarning ? (
              <div
                role="alert"
                data-testid="sensitive-warning-banner"
                className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-xs text-amber-950"
              >
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-status-deferred shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-amber-950">
                      敏感列已自动屏蔽（未读取、未保存）
                    </div>
                    <p className="mt-1 font-medium">{activeBatch.sensitiveWarning}</p>
                    <p className="mt-1 text-[11px] text-amber-900/90">
                      为保护会员隐私合规，上述敏感列的全部单元格内容已被跳过，不会出现在预览、数据库或审计日志中。
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {/* 确认入库成功摘要卡片 */}
            {activeBatch.status === 'CONFIRMED' && activeBatch.summary.confirmResult ? (
              <div
                data-testid="confirm-result-summary"
                className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-950"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-5 h-5 text-status-paid shrink-0 mt-0.5" />
                    <div>
                      <div className="text-sm font-semibold text-status-paid">
                        批次已成功事务入库
                      </div>
                      <p className="mt-1 leading-relaxed">
                        新建会员 <strong>{activeBatch.summary.confirmResult.createdMembersCount}</strong> 名 ·
                        更新已有会籍 <strong>{activeBatch.summary.confirmResult.updatedMembersCount}</strong> 名 ·
                        挂接关联单位 <strong>{activeBatch.summary.confirmResult.attachedAffiliatedOrgCount}</strong> 家 ·
                        新建单位 <strong>{activeBatch.summary.confirmResult.createdOrgsCount}</strong> 家 ·
                        复用单位 <strong>{activeBatch.summary.confirmResult.reusedOrgsCount}</strong> 次 ·
                        跳过 <strong>{activeBatch.summary.confirmResult.skippedCount}</strong> 行 ·
                        错误跳过 <strong>{activeBatch.summary.confirmResult.errorSkippedCount}</strong> 行
                      </p>
                    </div>
                  </div>
                  <Link
                    to="/members"
                    className="inline-flex items-center justify-center rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
                  >
                    前往会员名册查看
                  </Link>
                </div>
              </div>
            ) : null}

            {/* 统计卡片 */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {[
                { label: '非空数据行', value: activeBatch.summary.totalDataRows, accent: 'text-pine' },
                {
                  label: '待裁决 / 需人工确认',
                  value: `${activeBatch.summary.pendingDecisionCount} / ${activeBatch.summary.needsDecisionCount}`,
                  accent:
                    activeBatch.summary.pendingDecisionCount > 0
                      ? 'text-status-deferred'
                      : 'text-status-paid',
                },
                { label: '可直接新建', value: activeBatch.summary.readyCreateCount, accent: 'text-status-paid' },
                { label: '已有拟更新', value: activeBatch.summary.existingMemberUpdateCount, accent: 'text-sky-700' },
                { label: '错误行', value: activeBatch.summary.errorCount, accent: 'text-status-overdue' },
                { label: '跳过空行', value: activeBatch.summary.skippedBlankCount, accent: 'text-ink-muted' },
              ].map((card) => (
                <div
                  key={card.label}
                  className="rounded-lg border border-warm-border bg-warm-paper/50 px-3 py-2.5"
                >
                  <div className="text-[11px] text-ink-muted">{card.label}</div>
                  <div className={`mt-1 text-lg font-semibold ${card.accent}`}>{card.value}</div>
                </div>
              ))}
            </div>

            {/* 人工裁决保存与确认入库操作条 */}
            {activeBatch.status === 'PREVIEWED' ? (
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-warm-border bg-warm-paper/60 px-4 py-3">
                <div className="text-xs text-ink">
                  {activeBatch.summary.pendingDecisionCount > 0 || hasUnsavedChanges ? (
                    <span className="text-status-deferred font-medium">
                      {unselectedCount > 0
                        ? `尚有 ${unselectedCount} 条待裁决行未选择处理方式，请全部选择并保存后再确认导入。`
                        : hasUnsavedChanges
                          ? `已选择 ${dirtyDecisions.length} 项待保存裁决，请先点击「保存裁决」再确认入库。`
                          : `尚有 ${activeBatch.summary.pendingDecisionCount} 条未保存裁决，请先保存。`}
                    </span>
                  ) : (
                    <span className="text-status-paid font-medium">
                      全部待裁决行已处理并保存，可立即点击「确认导入」完成一次性事务入库。
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {activeBatch.summary.needsDecisionCount > 0 ? (
                    <button
                      type="button"
                      onClick={handleSaveDecisions}
                      disabled={!hasUnsavedChanges || saveDecisionsMutation.isPending}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-pine bg-white px-3.5 py-2 text-xs font-medium text-pine hover:bg-pine/5 disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      <Save className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {saveDecisionsMutation.isPending
                          ? '正在保存...'
                          : `保存裁决${hasUnsavedChanges ? `（${dirtyDecisions.length}）` : ''}`}
                      </span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={handleConfirmBatch}
                    disabled={!canConfirm}
                    title={
                      !canConfirm
                        ? '须先完成并保存全部待裁决行，方可确认导入'
                        : '点击后在单事务内一次性落库'
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-45 disabled:cursor-not-allowed"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{confirmMutation.isPending ? '正在事务入库...' : '确认导入'}</span>
                  </button>
                </div>
              </div>
            ) : null}

            {/* 分类筛选 Tab */}
            <div
              role="tablist"
              aria-label="导入行分类筛选"
              className="flex flex-wrap gap-1.5 border-b border-warm-border pb-2.5"
            >
              {(
                [
                  { id: 'ALL', label: `全部 (${activeBatch.summary.totalDataRows})` },
                  {
                    id: 'PENDING_DECISION',
                    label: `待裁决 (${activeBatch.summary.needsDecisionCount})`,
                  },
                  { id: 'ERROR', label: `错误行 (${activeBatch.summary.errorCount})` },
                  { id: 'READY_CREATE', label: `可直接新建 (${activeBatch.summary.readyCreateCount})` },
                  {
                    id: 'EXISTING_MEMBER_UPDATE',
                    label: `拟更新 (${activeBatch.summary.existingMemberUpdateCount})`,
                  },
                ] as const
              ).map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      selected
                        ? 'bg-pine text-white'
                        : 'bg-warm-paper text-ink-muted hover:text-pine'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* 逐行明细与裁决表 */}
            <div className="overflow-x-auto rounded-lg border border-warm-border">
              <table className="min-w-full divide-y divide-warm-border text-xs">
                <thead className="bg-warm-paper/75 text-left text-[11px] font-semibold text-ink-muted">
                  <tr>
                    <th className="px-3 py-2.5 whitespace-nowrap">Excel 行号</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">分类</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">姓名</th>
                    <th className="px-3 py-2.5">单位名称</th>
                    <th className="px-3 py-2.5 whitespace-nowrap">职务</th>
                    <th className="px-3 py-2.5">行业 / 单位类型</th>
                    <th className="px-3 py-2.5">冲突说明 / 错误原因</th>
                    <th className="px-3 py-2.5 min-w-[240px]">人工裁决 / 处理结果</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-warm-border bg-white">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-ink-muted">
                        当前筛选条件下暂无数据行
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => {
                      const options = row.needsDecision ? buildDecisionOptions(row) : [];
                      const draftVal = decisionDrafts[row.rowNo] ?? '';
                      const savedVal = encodeDecisionChoice(row);
                      const isRowDirty = row.needsDecision && draftVal !== savedVal;

                      return (
                        <tr
                          key={row.id}
                          data-testid={`import-row-${row.rowNo}`}
                          className="hover:bg-warm-paper/30 align-top"
                        >
                          <td className="px-3 py-2.5 font-mono text-ink-muted whitespace-nowrap">
                            第 {row.rowNo} 行
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getClassificationBadgeClass(
                                row.classification,
                              )}`}
                            >
                              {row.classificationLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-medium text-ink whitespace-nowrap">
                            {row.parsed.name ?? <span className="text-status-overdue">（空）</span>}
                          </td>
                          <td className="px-3 py-2.5 text-ink max-w-[240px]">
                            <div className="break-words">
                              {row.parsed.orgName ?? (
                                <span className="text-status-overdue">（空）</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-ink">
                            {row.parsed.titleLabel ??
                              (row.parsed.rawTitle ? (
                                <span className="text-status-overdue">{row.parsed.rawTitle}</span>
                              ) : (
                                <span className="text-ink-muted">暂无在任职务</span>
                              ))}
                          </td>
                          <td className="px-3 py-2.5 text-ink-muted max-w-[180px]">
                            <div>
                              {row.parsed.industryLabel ? (
                                <span className="text-ink">{row.parsed.industryLabel}</span>
                              ) : row.parsed.rawIndustryText ? (
                                <span className="text-status-deferred">
                                  待补（原文：{row.parsed.rawIndustryText}）
                                </span>
                              ) : (
                                <span>行业待补</span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px]">
                              {row.parsed.unitTypeLabel ?? '单位类型待补'}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 max-w-[260px]">
                            <div
                              className={
                                row.classification === 'ERROR'
                                  ? 'text-status-overdue font-medium'
                                  : 'text-ink-muted'
                              }
                            >
                              {renderConflictDescription(row)}
                            </div>
                            {row.classification === 'ERROR' ? (
                              <div className="mt-1 text-[11px] text-ink-muted break-all">
                                原始非敏感列：
                                {Object.entries(row.rawNonSensitive)
                                  .filter(([, v]) => v.length > 0)
                                  .map(([k, v]) => `${k}=${v}`)
                                  .join(' ｜ ') || '（空）'}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5">
                            {activeBatch.status === 'PREVIEWED' && row.needsDecision ? (
                              <div className="space-y-1">
                                <select
                                  aria-label={`第 ${row.rowNo} 行裁决`}
                                  value={draftVal}
                                  onChange={(e) => {
                                    const nextVal = e.target.value;
                                    setDecisionDrafts((prev) => ({
                                      ...prev,
                                      [row.rowNo]: nextVal,
                                    }));
                                  }}
                                  className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink focus:border-pine focus:outline-none"
                                >
                                  <option value="">-- 请选择裁决决定 --</option>
                                  {options.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                                <div className="text-[11px]">
                                  {isRowDirty ? (
                                    <span className="text-status-deferred">待点击「保存裁决」</span>
                                  ) : row.decisionAction ? (
                                    <span className="text-status-paid">
                                      已保存：{row.decisionActionLabel}
                                    </span>
                                  ) : (
                                    <span className="text-status-overdue">尚未裁决</span>
                                  )}
                                </div>
                              </div>
                            ) : row.resultStatusLabel ? (
                              <span className="inline-flex items-center rounded-md bg-warm-paper px-2 py-0.5 text-[11px] font-medium text-pine">
                                {row.resultStatusLabel}
                              </span>
                            ) : row.classification === 'ERROR' ? (
                              <span className="text-[11px] text-ink-muted">确认时自动跳过（留存备查）</span>
                            ) : (
                              <span className="text-[11px] text-status-paid">确认时自动新建</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {/* 历史导入批次列表（桌面端表格 + 移动端卡片） */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-pine" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-pine">历史导入批次记录</h2>
            </div>
            <span className="text-xs text-ink-muted">
              共 {historyQuery.data?.total ?? 0} 个批次
            </span>
          </div>

          {historyQuery.isLoading ? (
            <div className="rounded-lg border border-warm-border bg-white px-4 py-6 text-center text-xs text-ink-muted">
              正在加载历史导入批次...
            </div>
          ) : (historyQuery.data?.items.length ?? 0) === 0 ? (
            <div className="rounded-lg border border-warm-border bg-white px-4 py-6 text-center text-xs text-ink-muted">
              暂无导入记录，请先上传 .xlsx 会员名单执行预检
            </div>
          ) : (
            <>
              {/* 桌面端历史批次表格（BUG-10: 文件名左对齐右侧省略 + title；敏感列防竖排） */}
              <div className="hidden md:block overflow-x-auto rounded-lg border border-warm-border">
                <table className="w-full divide-y divide-warm-border text-xs">
                  <thead className="bg-warm-paper/75 text-left text-[11px] font-semibold text-ink-muted">
                    <tr>
                      <th className="px-3 py-2.5 whitespace-nowrap text-left">文件名</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">状态</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">数据行 / 错误行</th>
                      <th className="px-3 py-2.5 whitespace-nowrap min-w-[112px]">已忽略敏感列</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">上传人与时间</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">确认人与时间</th>
                      <th className="px-3 py-2.5 whitespace-nowrap text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border bg-white">
                    {historyQuery.data!.items.map((item) => (
                      <tr key={item.id} className="hover:bg-warm-paper/30">
                        <td className="px-3 py-2.5 font-medium text-ink text-left max-w-[220px]">
                          <div className="truncate text-left" title={item.filename}>
                            {item.filename}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                              item.status === 'CONFIRMED'
                                ? 'bg-emerald-50 text-status-paid border-emerald-200'
                                : 'bg-bronze-soft text-bronze border-bronze/35'
                            }`}
                          >
                            {item.statusLabel}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-ink-muted">
                          共 {item.summary.totalDataRows} 行
                          {item.summary.confirmResult
                            ? `（新建 ${item.summary.confirmResult.createdMembersCount} / 更新 ${item.summary.confirmResult.updatedMembersCount} / 关联 ${item.summary.confirmResult.attachedAffiliatedOrgCount}）`
                            : `（待裁决 ${item.summary.pendingDecisionCount}）`}
                          {item.summary.errorCount > 0 ? (
                            <span className="ml-1 text-status-overdue">
                              · 错误 {item.summary.errorCount} 行
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 text-ink-muted whitespace-nowrap min-w-[112px]">
                          {item.ignoredSensitiveHeaders.length > 0 ? (
                            <span
                              className="text-status-deferred whitespace-nowrap"
                              title={item.ignoredSensitiveHeaders.join('、')}
                            >
                              {item.ignoredSensitiveHeaders.join('、')}
                            </span>
                          ) : (
                            '无'
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-ink-muted">
                          <div>{item.createdByDisplayName}</div>
                          <div className="text-[11px]">
                            {formatBeijingDateTime(item.createdAt)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-ink-muted">
                          {item.confirmedAt ? (
                            <>
                              <div>{item.confirmedByDisplayName ?? '—'}</div>
                              <div className="text-[11px]">
                                {formatBeijingDateTime(item.confirmedAt)}
                              </div>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {item.status === 'PREVIEWED' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  loadBatchMutation.mutate({
                                    batchId: item.id,
                                    mode: 'WORKSPACE',
                                  })
                                }
                                className="rounded-md border border-pine px-2.5 py-1 text-xs font-medium text-pine hover:bg-pine/5 whitespace-nowrap"
                              >
                                继续裁决
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() =>
                                loadBatchMutation.mutate({ batchId: item.id, mode: 'MODAL' })
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-warm-paper whitespace-nowrap shrink-0"
                            >
                              <Eye className="w-3.5 h-3.5 text-pine shrink-0" />
                              <span>查看原始行</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* BUG-13: 390px 移动端历史导入批次卡片视图，零横向滑动 */}
              <div
                data-testid="imports-history-mobile-cards"
                className="md:hidden space-y-2.5"
              >
                {historyQuery.data!.items.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-xl border border-warm-border bg-white p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className="font-semibold text-pine break-all min-w-0"
                        title={item.filename}
                      >
                        {item.filename}
                      </div>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium shrink-0 ${
                          item.status === 'CONFIRMED'
                            ? 'bg-emerald-50 text-status-paid border-emerald-200'
                            : 'bg-bronze-soft text-bronze border-bronze/35'
                        }`}
                      >
                        {item.statusLabel}
                      </span>
                    </div>

                    <div className="rounded-lg bg-warm-paper/60 px-2.5 py-2 space-y-1 text-[11px] text-ink-muted">
                      <div>
                        数据统计：共 <strong className="text-ink">{item.summary.totalDataRows}</strong> 行
                        {item.summary.confirmResult
                          ? `（新建 ${item.summary.confirmResult.createdMembersCount} / 更新 ${item.summary.confirmResult.updatedMembersCount} / 关联 ${item.summary.confirmResult.attachedAffiliatedOrgCount}）`
                          : `（待裁决 ${item.summary.pendingDecisionCount}）`}
                        {item.summary.errorCount > 0 ? (
                          <span className="ml-1 text-status-overdue font-medium">
                            · 错误 {item.summary.errorCount} 行
                          </span>
                        ) : null}
                      </div>
                      <div>
                        已忽略敏感列：
                        {item.ignoredSensitiveHeaders.length > 0 ? (
                          <span className="text-status-deferred font-medium">
                            {item.ignoredSensitiveHeaders.join('、')}
                          </span>
                        ) : (
                          '无'
                        )}
                      </div>
                      <div>
                        上传：{item.createdByDisplayName} · {formatBeijingDateTime(item.createdAt)}
                      </div>
                      {item.confirmedAt ? (
                        <div>
                          确认：{item.confirmedByDisplayName ?? '—'} ·{' '}
                          {formatBeijingDateTime(item.confirmedAt)}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                      {item.status === 'PREVIEWED' ? (
                        <button
                          type="button"
                          onClick={() =>
                            loadBatchMutation.mutate({ batchId: item.id, mode: 'WORKSPACE' })
                          }
                          className="rounded-md border border-pine px-2.5 py-1 text-xs font-medium text-pine hover:bg-pine/5"
                        >
                          继续裁决
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          loadBatchMutation.mutate({ batchId: item.id, mode: 'MODAL' })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-warm-paper"
                      >
                        <Eye className="w-3.5 h-3.5 text-pine shrink-0" />
                        <span>查看原始行</span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>
      </div>

      {/* 历史批次原始行回溯弹窗 */}
      <ModalDialog
        open={historyModalBatch !== null}
        onOpenChange={(open) => {
          if (!open) {
            setHistoryModalBatch(null);
          }
        }}
        title={historyModalBatch ? `批次原始行回溯：${historyModalBatch.filename}` : '批次原始行回溯'}
        description="展示该导入批次保存的全部非敏感原始列内容、错误原因、人工裁决及最终入库结果。"
        size="lg"
      >
        {historyModalBatch ? (
          <div className="space-y-3">
            {historyModalBatch.sensitiveWarning ? (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {historyModalBatch.sensitiveWarning}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: `全部行 (${historyModalBatch.rows.length})` },
                  {
                    id: 'ERROR',
                    label: `错误行 (${historyModalBatch.summary.errorCount})`,
                  },
                  {
                    id: 'SKIPPED',
                    label: `已跳过 (${
                      historyModalBatch.rows.filter(
                        (r) => r.resultStatus === 'SKIPPED' || r.resultStatus === 'ERROR_SKIPPED',
                      ).length
                    })`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHistoryModalFilter(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                    historyModalFilter === tab.id
                      ? 'bg-pine text-white'
                      : 'bg-warm-paper text-ink-muted hover:text-pine'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="max-h-[52vh] overflow-y-auto space-y-2 pr-1">
              {historyModalRows.length === 0 ? (
                <div className="py-6 text-center text-xs text-ink-muted">当前筛选下无数据行</div>
              ) : (
                historyModalRows.map((row) => (
                  <div
                    key={row.id}
                    className="rounded-lg border border-warm-border bg-warm-paper/35 p-3 text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-pine">第 {row.rowNo} 行</span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getClassificationBadgeClass(
                            row.classification,
                          )}`}
                        >
                          {row.classificationLabel}
                        </span>
                      </div>
                      <span className="text-[11px] text-ink-muted">
                        {row.resultStatusLabel ?? row.decisionActionLabel ?? '待处理'}
                      </span>
                    </div>

                    {row.errorReason ? (
                      <div className="text-status-overdue font-medium">
                        错误原因：{row.errorReason}
                      </div>
                    ) : null}

                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-muted">
                      {Object.entries(row.rawNonSensitive).map(([k, v]) => (
                        <span key={k}>
                          <strong className="text-ink">{k}：</strong>
                          {v || '（空）'}
                        </span>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}
      </ModalDialog>
    </AppShell>
  );
}
