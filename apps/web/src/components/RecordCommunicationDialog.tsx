import {
  COMM_METHOD_LABELS,
  COMM_METHODS,
  COMM_REPLY_TYPE_LABELS,
  COMM_REPLY_TYPES,
  type CommMethod,
  type CommReplyType,
  type CreateDuesCommunicationRequestInput,
  type DuesCommunicationDto,
} from '@chamber/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiClientError, duesApi } from '../lib/api-client';
import { getShanghaiTodayIsoDate } from '../lib/format';
import { ModalDialog } from './ModalDialog';

export interface RecordCommunicationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assessmentId: string;
  memberId?: string;
  contextLabel?: string;
  onSuccess?: (communication: DuesCommunicationDto) => void;
}

export function RecordCommunicationDialog({
  open,
  onOpenChange,
  assessmentId,
  memberId,
  contextLabel,
  onSuccess,
}: RecordCommunicationDialogProps) {
  const queryClient = useQueryClient();

  const [commDate, setCommDate] = useState(() => getShanghaiTodayIsoDate());
  const [method, setMethod] = useState<CommMethod>('PHONE');
  const [contactPerson, setContactPerson] = useState('');
  const [replyType, setReplyType] = useState<CommReplyType>('NO_REPLY');
  const [promisedPayDate, setPromisedPayDate] = useState('');
  const [nextFollowUpDate, setNextFollowUpDate] = useState('');
  const [content, setContent] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCommDate(getShanghaiTodayIsoDate());
      setMethod('PHONE');
      setContactPerson('');
      setReplyType('NO_REPLY');
      setPromisedPayDate('');
      setNextFollowUpDate('');
      setContent('');
      setFormError(null);
    }
  }, [open, assessmentId]);

  const mutation = useMutation({
    mutationFn: (payload: CreateDuesCommunicationRequestInput) =>
      duesApi.createCommunication(assessmentId, payload),
    onSuccess: async (created) => {
      onOpenChange(false);
      const invalidations: Array<Promise<unknown>> = [
        queryClient.invalidateQueries({ queryKey: ['dues-assessment-detail', assessmentId] }),
        queryClient.invalidateQueries({ queryKey: ['dues-communications', assessmentId] }),
        queryClient.invalidateQueries({ queryKey: ['workbench-reminders'] }),
      ];
      if (memberId) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: ['member-detail', memberId] }),
        );
      } else {
        invalidations.push(queryClient.invalidateQueries({ queryKey: ['member-detail'] }));
      }
      await Promise.all(invalidations);
      onSuccess?.(created);
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : '保存沟通记录失败，请稍后重试');
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (mutation.isPending) return;
    setFormError(null);

    const todayShanghai = getShanghaiTodayIsoDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(commDate.trim())) {
      setFormError('请选择有效的沟通日期');
      return;
    }
    if (commDate.trim() > todayShanghai) {
      setFormError('沟通日期不能晚于今天');
      return;
    }
    if (replyType === 'PROMISED_PAY' && !/^\d{4}-\d{2}-\d{2}$/.test(promisedPayDate.trim())) {
      setFormError('答复类型为“承诺缴费”时，必须填写承诺缴费日期');
      return;
    }
    if (!content.trim()) {
      setFormError('请填写沟通内容');
      return;
    }

    mutation.mutate({
      commDate: commDate.trim(),
      method,
      contactPerson: contactPerson.trim() || null,
      replyType,
      promisedPayDate: replyType === 'PROMISED_PAY' ? promisedPayDate.trim() : null,
      nextFollowUpDate: nextFollowUpDate.trim() || null,
      content: content.trim(),
    });
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="登记缴费催缴沟通"
      description={
        contextLabel
          ? `${contextLabel} · 同日支持录入多条，工作台以最新一条沟通为准。`
          : '同日支持录入多条，工作台自动以最新一条沟通更新提醒状态，不会改动实收金额或正式延期日期。'
      }
    >
      <form noValidate onSubmit={handleSubmit} className="space-y-3 text-xs">
        {formError ? (
          <div
            role="alert"
            className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
          >
            {formError}
          </div>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block space-y-1">
            <span className="font-medium text-ink">
              沟通日期 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="date"
              required
              max={getShanghaiTodayIsoDate()}
              value={commDate}
              onChange={(e) => setCommDate(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              沟通方式 <span className="text-status-overdue">*</span>
            </span>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as CommMethod)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              {COMM_METHODS.map((m) => (
                <option key={m} value={m}>
                  {COMM_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="block space-y-1">
            <span className="font-medium text-ink">
              对方答复类型 <span className="text-status-overdue">*</span>
            </span>
            <select
              value={replyType}
              onChange={(e) => {
                const next = e.target.value as CommReplyType;
                setReplyType(next);
                if (next !== 'PROMISED_PAY') {
                  setPromisedPayDate('');
                }
              }}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              {COMM_REPLY_TYPES.map((rt) => (
                <option key={rt} value={rt}>
                  {COMM_REPLY_TYPE_LABELS[rt]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">对接人（可选）</span>
            <input
              type="text"
              maxLength={64}
              value={contactPerson}
              onChange={(e) => setContactPerson(e.target.value)}
              placeholder="如：会员本人 / 财务负责人"
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>
        </div>

        {replyType === 'REQUEST_DEFER' ? (
          <div className="rounded-lg border border-amber-300/70 bg-amber-50/80 px-3 py-2 text-[11px] text-status-deferred flex items-start gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              提示：沟通记录中的“申请延期”仅作口头意向留痕，不会自动修改会费正式延期截止日；如需正式批准延期，请前往会费详情页操作「登记延期」。
            </span>
          </div>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {replyType === 'PROMISED_PAY' ? (
            <label className="block space-y-1">
              <span className="font-medium text-ink">
                承诺缴费日期 <span className="text-status-overdue">*</span>
              </span>
              <input
                type="date"
                required
                value={promisedPayDate}
                onChange={(e) => setPromisedPayDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </label>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">下次跟进日期（可选）</span>
            <input
              type="date"
              value={nextFollowUpDate}
              onChange={(e) => setNextFollowUpDate(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="font-medium text-ink">
            沟通内容 <span className="text-status-overdue">*</span>
          </span>
          <textarea
            rows={3}
            required
            maxLength={2000}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="请记录本次催缴沟通要点、会员答复详情及后续跟进计划"
            className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
          />
        </label>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={mutation.isPending}
            className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
          >
            {mutation.isPending ? '保存中...' : '保存沟通记录'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
