import {
  ChangePasswordRequestSchema,
  LoginRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { ApiEnvConfig } from '../config/env.js';
import {
  clearAuthCookies,
  extractRequestMeta,
  setAuthCookies,
} from '../security/middleware.js';
import type { AuthService } from '../services/auth.service.js';

export function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService,
  env: ApiEnvConfig,
): void {
  app.get('/api/v1/auth/captcha', async (request, reply) => {
    const query = request.query as { username?: string } | undefined;
    const username = typeof query?.username === 'string' ? query.username : undefined;
    const data = await authService.issueCaptcha(request.ip || null, username);
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send({ data });
  });

  app.post('/api/v1/auth/login', async (request, reply) => {
    const input = LoginRequestSchema.parse(request.body ?? {});
    const result = await authService.login(input, extractRequestMeta(request));
    setAuthCookies(reply, env, result.sessionToken, result.csrfToken);
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send({ data: result.user });
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    await authService.logout(request.actor!);
    clearAuthCookies(reply, env);
    return reply.code(200).send({ data: { loggedOut: true } });
  });

  app.get('/api/v1/auth/me', async (request, reply) => {
    const data = await authService.getCurrentUser(request.actor!);
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send({ data });
  });

  app.post('/api/v1/auth/change-password', async (request, reply) => {
    const input = ChangePasswordRequestSchema.parse(request.body ?? {});
    await authService.changeOwnPassword(request.actor!, input);
    clearAuthCookies(reply, env);
    return reply.code(200).send({
      data: {
        passwordChanged: true,
        reloginRequired: true,
      },
    });
  });
}
