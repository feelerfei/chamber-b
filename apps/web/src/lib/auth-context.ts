import type { AuthUserDto, PermissionCode } from '@chamber/contracts';
import { createContext, useContext } from 'react';

export const AUTH_ME_QUERY_KEY = ['auth', 'me'] as const;

export interface AuthContextValue {
  user: AuthUserDto | null;
  isLoading: boolean;
  hasPermission: (permission: PermissionCode) => boolean;
  hasAnyPermission: (permissions: readonly PermissionCode[]) => boolean;
  setAuthUser: (user: AuthUserDto | null) => void;
  clearAuth: () => void;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
