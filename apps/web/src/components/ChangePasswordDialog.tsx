import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiClientError, authApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import { ModalDialog } from './ModalDialog';

interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChangePasswordDialog({ open, onOpenChange }: ChangePasswordDialogProps) {
  const { clearAuth } = useAuth();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setErrorMessage(null);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetForm();
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    if (newPassword !== confirmPassword) {
      setErrorMessage('两次输入的新密码不一致');
      return;
    }

    setSubmitting(true);
    try {
      await authApi.changePassword({
        currentPassword,
        newPassword,
      });
      resetForm();
      onOpenChange(false);
      // DEC-15: 本人改密后吊销全部有效会话并要求重新登录
      clearAuth();
      navigate('/login?reason=password_changed', { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('修改密码失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={handleOpenChange}
      title="修改登录密码"
      description="修改成功后，当前账号所有已登录设备的会话将立即失效，需要使用新密码重新登录。"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {errorMessage ? (
          <div
            role="alert"
            className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue"
          >
            {errorMessage}
          </div>
        ) : null}

        <div>
          <label
            htmlFor="cp-current"
            className="block text-xs font-medium text-ink mb-1"
          >
            当前密码
          </label>
          <input
            id="cp-current"
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="cp-new" className="block text-xs font-medium text-ink mb-1">
            新密码
          </label>
          <input
            id="cp-new"
            type="password"
            autoComplete="new-password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
          />
          <p className="mt-1 text-[11px] text-ink-muted">
            至少 10 位，不得包含用户名或纯数字，须含大小写字母/数字/符号中的至少 2 类。
          </p>
        </div>

        <div>
          <label
            htmlFor="cp-confirm"
            className="block text-xs font-medium text-ink mb-1"
          >
            确认新密码
          </label>
          <input
            id="cp-confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => handleOpenChange(false)}
            className="rounded-lg border border-warm-border bg-white px-4 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
          >
            {submitting ? '提交中...' : '确认修改'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
