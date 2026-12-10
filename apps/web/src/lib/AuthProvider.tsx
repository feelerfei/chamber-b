import type { AuthUserDto, PermissionCode } from '@chamber/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiClientError, authApi, setUnauthorizedHandler } from './api-client';
import { AUTH_ME_QUERY_KEY, AuthContext, type AuthContextValue } from './auth-context';

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  const meQuery = useQuery<AuthUserDto | null>({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: async () => {
      try {
        return await authApi.me({ skipUnauthorizedRedirect: true });
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          return null;
        }
        throw err;
      }
    },
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });

  const clearAuth = useCallback(() => {
    queryClient.setQueryData(AUTH_ME_QUERY_KEY, null);
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== 'auth',
    });
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler((code) => {
      clearAuth();
      if (location.pathname !== '/login') {
        const reason = code === 'SESSION_REVOKED' ? 'session_revoked' : 'session_expired';
        navigate(`/login?reason=${reason}`, { replace: true });
      }
    });
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [clearAuth, location.pathname, navigate]);

  const setAuthUser = useCallback(
    (nextUser: AuthUserDto | null) => {
      queryClient.setQueryData(AUTH_ME_QUERY_KEY, nextUser);
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // Ignore network/401 error on logout; still clear local state
    } finally {
      clearAuth();
      navigate('/login', { replace: true });
    }
  }, [clearAuth, navigate]);

  const user = meQuery.data ?? null;

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading: meQuery.isPending,
      hasPermission: (permission: PermissionCode) =>
        Boolean(user?.permissions.includes(permission)),
      hasAnyPermission: (permissions: readonly PermissionCode[]) =>
        Boolean(user && permissions.some((p) => user.permissions.includes(p))),
      setAuthUser,
      clearAuth,
      logout,
    }),
    [user, meQuery.isPending, setAuthUser, clearAuth, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
