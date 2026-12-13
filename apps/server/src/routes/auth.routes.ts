import { randomUUID } from 'node:crypto';
import { FastifyPluginAsync, FastifyRequest } from 'fastify';
import {
  AuthResponse,
  LoginDto,
  RegisterDto,
  UserPayload,
} from '@atelier/shared';
import {
  authErrorBody,
  findUserById,
  findUserByUsername,
  registerGuestUser,
  registerUser,
  removeGuestIdentity,
  toUserPayload,
  updateUserProfile,
  verifyPassword,
} from '../services/auth.service';
import { getClientIp, sendRateLimit } from '../utils/http-rate-limit';
import { SlidingWindowRateLimiter } from '../utils/rate-limiter';

export const authRoutes: FastifyPluginAsync = async (fastify) => {
  const loginLimiter = new SlidingWindowRateLimiter({ windowMs: 10 * 60_000, max: 10 });
  const registerLimiter = new SlidingWindowRateLimiter({ windowMs: 60 * 60_000, max: 10 });
  const guestLimiter = new SlidingWindowRateLimiter({ windowMs: 60_000, max: 15 });

  // avatarUrl is a data URL: inside the token it pushes every request past Node's 16KB header limit.
  // `authenticate` re-reads the account anyway, so the token only needs identity.
  const signToken = (u: UserPayload) =>
    fastify.jwt.sign({
      id: u.id, username: u.username, displayName: u.displayName, serverRole: u.serverRole, jti: randomUUID(),
    });

  const clearUnusedGuest = async (request: FastifyRequest, userId: string) => {
    if (!request.headers.authorization) return;
    try {
      const previous = await request.jwtVerify<UserPayload>();
      if (previous.id !== userId && removeGuestIdentity(previous.id)) fastify.roomManager.disconnectUser(previous.id);
    } catch (err) {
      request.log.debug({ err }, 'Previous guest could not be removed');
    }
  };

  // POST /api/auth/guest - Instantly create guest identity with valid JWT
  fastify.post<{ Body: { displayName?: string } }>('/guest', async (request, reply) => {
    const limit = guestLimiter.consume(getClientIp(request));
    if (!limit.allowed) return sendRateLimit(reply, limit.retryAfterSeconds);
    try {
      const user = await registerGuestUser(request.body?.displayName);
      const token = signToken(user);
      const res: AuthResponse = { token, user };
      return reply.code(201).send(res);
    } catch (err) {
      return reply.code(400).send(authErrorBody(err));
    }
  });
  // POST /api/auth/register
  fastify.post<{ Body: RegisterDto }>('/register', async (request, reply) => {
    const limit = registerLimiter.consume(getClientIp(request));
    if (!limit.allowed) return sendRateLimit(reply, limit.retryAfterSeconds);
    const { username, password, displayName } = request.body || ({} as RegisterDto);

    if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
      return reply.code(400).send({ error: '帳號與密碼為必填項目', code: 'AUTH_CREDENTIALS_REQUIRED' });
    }
    if (password.length < 6) {
      return reply.code(400).send({ error: '密碼長度至少需 6 個字元', code: 'AUTH_PASSWORD_TOO_SHORT' });
    }

    try {
      // serverRole from the body is ignored: self-registration must never mint admins
      const user = await registerUser({
        username,
        password,
        displayName: displayName === undefined ? username : displayName,
        serverRole: 'member',
      });

      const token = signToken(user);
      await clearUnusedGuest(request, user.id);
      const res: AuthResponse = { token, user };
      return reply.code(201).send(res);
    } catch (err) {
      return reply.code(400).send(authErrorBody(err));
    }
  });

  // POST /api/auth/login
  fastify.post<{ Body: LoginDto }>('/login', async (request, reply) => {
    const { username, password } = request.body || ({} as LoginDto);

    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return reply.code(400).send({ error: '請輸入帳號與密碼', code: 'AUTH_CREDENTIALS_REQUIRED' });
    }

    const key = `${getClientIp(request)}:${username.trim().toLowerCase()}`;
    const attempt = loginLimiter.reserve(key);
    if (!attempt.allowed) return sendRateLimit(reply, attempt.retryAfterSeconds);
    try {
      const user = findUserByUsername(username);
      if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
        loginLimiter.record(key);
        return reply.code(401).send({ error: '帳號或密碼錯誤', code: 'AUTH_INVALID_CREDENTIALS' });
      }
      if (!user.isActive) {
        return reply.code(403).send({ error: '此帳號已被管理員停用', code: 'AUTH_ACCOUNT_DISABLED' });
      }

      loginLimiter.clear(key);
      const payload = toUserPayload(user);
      const token = signToken(payload);
      await clearUnusedGuest(request, payload.id);
      const res: AuthResponse = { token, user: payload };
      return reply.send(res);
    } finally {
      attempt.release();
    }
  });

  fastify.post('/refresh', {
    preHandler: [fastify.authenticate],
    handler: async (request): Promise<AuthResponse> => {
      const user = request.user as UserPayload;
      return { token: signToken(user), user };
    },
  });

  // GET /api/auth/me
  fastify.get('/me', {
    preHandler: [fastify.authenticate],
    handler: async (request, reply) => {
      const user = request.user as UserPayload;
      const current = findUserById(user.id);
      if (!current) {
        return reply.code(404).send({ error: '使用者不存在', code: 'AUTH_USER_NOT_FOUND' });
      }
      return reply.send({ user: toUserPayload(current) });
    },
  });

  // PATCH /api/auth/profile - Update displayName and avatarUrl
  fastify.patch<{ Body: { displayName?: string; avatarUrl?: string | null } }>(
    '/profile',
    {
      preHandler: [fastify.authenticate],
      handler: async (request, reply) => {
        const user = request.user as UserPayload;
        try {
          const updated = updateUserProfile(user.id, request.body || {});
          const token = signToken(updated);
          return reply.send({ token, user: updated });
        } catch (err) {
          return reply.code(400).send(authErrorBody(err));
        }
      },
    }
  );
};
