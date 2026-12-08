import type { SystemRoleCode } from '@chamber/domain';
import { z } from 'zod';
import {
  PermissionCodeSchema,
  SystemRoleCodeSchema,
  UserStatusSchema,
} from './enums.js';

export const AUTH_CAPTCHA_MODES = ['always', 'adaptive', 'disabled'] as const;
export type AuthCaptchaMode = (typeof AUTH_CAPTCHA_MODES)[number];
export const AuthCaptchaModeSchema = z.enum(AUTH_CAPTCHA_MODES);

export const SYSTEM_ROLE_LABELS: Readonly<Record<SystemRoleCode, string>> = {
  COUNCIL_CHAIR: '理事长',
  SECRETARY_GENERAL: '秘书长',
  FINANCE: '财务',
  PRESIDENT: '会长',
  EXEC_VICE_PRESIDENT: '常务副会长',
  VICE_PRESIDENT: '其他副会长',
};

export const CaptchaResponseDataSchema = z
  .object({
    captchaId: z.string().uuid().nullable(),
    svg: z.string().nullable(),
    mode: AuthCaptchaModeSchema,
    required: z.boolean(),
  })
  .strip();

export type CaptchaResponseData = z.infer<typeof CaptchaResponseDataSchema>;

export const LoginRequestSchema = z.object({
  username: z.string().trim().min(1, '请输入用户名').max(64),
  password: z.string().min(1, '请输入密码').max(128),
  captchaId: z.string().trim().optional().nullable(),
  captchaCode: z.string().trim().optional().nullable(),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthUserDtoSchema = z
  .object({
    id: z.string().uuid(),
    username: z.string(),
    displayName: z.string(),
    roleCode: SystemRoleCodeSchema,
    roleName: z.string(),
    status: UserStatusSchema,
    permissions: z.array(PermissionCodeSchema),
    defaultRoute: z.string(),
    lastLoginAt: z.string().nullable(),
  })
  .strip();

export type AuthUserDto = z.infer<typeof AuthUserDtoSchema>;

export const ChangePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(128),
  newPassword: z.string().min(1, '请输入新密码').max(128),
});

export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>;
