import { z } from 'zod';
import { SystemRoleCodeSchema, UserStatusSchema } from './enums.js';
import { PaginationQuerySchema } from './envelope.js';

export const AdminUserDtoSchema = z
  .object({
    id: z.string().uuid(),
    username: z.string(),
    displayName: z.string(),
    roleCode: SystemRoleCodeSchema,
    roleName: z.string(),
    status: UserStatusSchema,
    lastLoginAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type AdminUserDto = z.infer<typeof AdminUserDtoSchema>;

export const ListAdminUsersQuerySchema = PaginationQuerySchema.extend({
  q: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
  roleCode: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(SystemRoleCodeSchema.optional()),
  status: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(UserStatusSchema.optional()),
});

export type ListAdminUsersQuery = z.infer<typeof ListAdminUsersQuerySchema>;

export const CreateAdminUserRequestSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, '用户名至少 3 个字符')
    .max(64, '用户名不能超过 64 个字符')
    .regex(/^[A-Za-z0-9_.-]+$/, '用户名仅支持字母、数字、下划线、点或连字符'),
  displayName: z.string().trim().min(1, '请输入显示姓名').max(64, '显示姓名不能超过 64 个字符'),
  roleCode: SystemRoleCodeSchema,
  password: z.string().min(1, '请输入初始密码').max(128),
});

export type CreateAdminUserRequest = z.infer<typeof CreateAdminUserRequestSchema>;

export const UpdateAdminUserRequestSchema = z
  .object({
    displayName: z
      .string()
      .trim()
      .min(1, '显示姓名不能为空')
      .max(64, '显示姓名不能超过 64 个字符')
      .optional(),
    roleCode: SystemRoleCodeSchema.optional(),
    status: UserStatusSchema.optional(),
  })
  .refine(
    (value) =>
      value.displayName !== undefined || value.roleCode !== undefined || value.status !== undefined,
    { message: '至少需要修改一项内容' },
  );

export type UpdateAdminUserRequest = z.infer<typeof UpdateAdminUserRequestSchema>;

export const ResetAdminUserPasswordRequestSchema = z.object({
  newPassword: z.string().min(1, '请输入新密码').max(128),
});

export type ResetAdminUserPasswordRequest = z.infer<typeof ResetAdminUserPasswordRequestSchema>;
