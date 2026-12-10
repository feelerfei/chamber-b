import type { CaptchaResponseData } from '@chamber/contracts';
import { Landmark, Lock, RefreshCw, ShieldCheck, User } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiClientError, authApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';

const REASON_MESSAGES: Record<string, string> = {
  session_revoked: '您的登录会话已失效或账号权限已变更，请重新登录。',
  session_expired: '登录会话已过期，请重新登录。',
  password_changed: '密码已修改，请使用新密码重新登录。',
};

export function LoginPage() {
  const { user, isLoading, setAuthUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [captcha, setCaptcha] = useState<CaptchaResponseData | null>(null);
  const [captchaCode, setCaptchaCode] = useState('');
  const [loadingCaptcha, setLoadingCaptcha] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const reasonCode = searchParams.get('reason') ?? '';
  const infoMessage = REASON_MESSAGES[reasonCode] ?? null;

  const fetchCaptcha = useCallback(async (targetUsername?: string) => {
    setLoadingCaptcha(true);
    try {
      const data = await authApi.getCaptcha(targetUsername);
      setCaptcha(data);
      setCaptchaCode('');
    } catch {
      // Keep login form usable; backend will validate on submit
    } finally {
      setLoadingCaptcha(false);
    }
  }, []);

  useEffect(() => {
    void fetchCaptcha();
  }, [fetchCaptcha]);

  if (!isLoading && user) {
    return <Navigate to={user.defaultRoute} replace />;
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      const loggedInUser = await authApi.login({
        username: username.trim(),
        password,
        captchaId: captcha?.required ? captcha.captchaId : undefined,
        captchaCode: captcha?.required ? captchaCode.trim() : undefined,
      });
      setAuthUser(loggedInUser);
      navigate(loggedInUser.defaultRoute, { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
        const shouldRefreshCaptcha =
          captcha?.required ||
          err.code === 'CAPTCHA_INVALID' ||
          err.details?.captchaRequired === true;
        if (shouldRefreshCaptcha) {
          void fetchCaptcha(username.trim());
        }
      } else {
        setErrorMessage('登录服务暂不可用，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const captchaImgSrc =
    captcha?.required && captcha.svg
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(captcha.svg)}`
      : null;

  return (
    <div className="min-h-screen bg-warm-paper flex flex-col justify-center px-4 py-10">
      <div className="w-full max-w-md mx-auto">
        <div className="rounded-2xl border border-warm-border bg-warm-card shadow-sm overflow-hidden">
          <div className="bg-pine px-6 py-6 text-white border-b border-pine-deep">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-pine-deep border border-bronze/50 flex items-center justify-center shrink-0">
                <Landmark className="w-6 h-6 text-bronze" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-semibold tracking-wide truncate">天津市宁夏商会</h1>
                <p className="text-xs text-white/75 mt-0.5 truncate">会员管理与服务系统</p>
              </div>
            </div>
          </div>

          <div className="p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-base font-semibold text-pine">内部账号登录</h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-bronze-soft px-2.5 py-0.5 text-[11px] font-medium text-bronze border border-bronze/30">
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                安全会话保护
              </span>
            </div>

            {infoMessage ? (
              <div
                role="status"
                className="mb-4 rounded-lg border border-bronze/40 bg-bronze-soft px-3.5 py-2.5 text-xs text-ink"
              >
                {infoMessage}
              </div>
            ) : null}

            {errorMessage ? (
              <div
                role="alert"
                className="mb-4 rounded-lg border border-status-overdue/30 bg-red-50 px-3.5 py-2.5 text-xs text-status-overdue"
              >
                {errorMessage}
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="login-username" className="block text-xs font-medium text-ink mb-1.5">
                  用户名
                </label>
                <div className="relative">
                  <User
                    className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    required
                    placeholder="请输入系统用户名"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white pl-9 pr-3 py-2.5 text-sm text-ink placeholder:text-ink-muted/60 focus:border-pine focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-medium text-ink mb-1.5">
                  登录密码
                </label>
                <div className="relative">
                  <Lock
                    className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="login-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    placeholder="请输入登录密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white pl-9 pr-3 py-2.5 text-sm text-ink placeholder:text-ink-muted/60 focus:border-pine focus:outline-none"
                  />
                </div>
              </div>

              {captcha?.required && captchaImgSrc ? (
                <div>
                  <label
                    htmlFor="login-captcha"
                    className="block text-xs font-medium text-ink mb-1.5"
                  >
                    图形验证码
                  </label>
                  <div className="flex items-center gap-2.5">
                    <input
                      id="login-captcha"
                      name="captchaCode"
                      type="text"
                      autoComplete="off"
                      required
                      maxLength={8}
                      placeholder="输入右侧字符"
                      value={captchaCode}
                      onChange={(e) => setCaptchaCode(e.target.value)}
                      className="flex-1 min-w-0 rounded-lg border border-warm-border bg-white px-3 py-2.5 text-sm text-ink uppercase tracking-widest focus:border-pine focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void fetchCaptcha(username.trim());
                      }}
                      disabled={loadingCaptcha}
                      title="点击刷新验证码"
                      aria-label="刷新图形验证码"
                      className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-warm-paper p-1 hover:border-pine transition-colors shrink-0"
                    >
                      <img
                        src={captchaImgSrc}
                        alt="图形验证码"
                        className="h-10 w-[124px] rounded object-contain"
                      />
                      <RefreshCw
                        className={`w-3.5 h-3.5 text-pine mr-1 ${loadingCaptcha ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>
              ) : null}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-pine px-4 py-2.5 text-sm font-medium text-white hover:bg-pine-hover transition-colors disabled:opacity-60"
              >
                {submitting ? '正在登录...' : '登录系统'}
              </button>
            </form>

            <p className="mt-5 text-[11px] text-ink-muted text-center leading-relaxed">
              仅限商会授权内部岗位使用 · 连续输错 5 次密码将自动锁定 15 分钟
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
