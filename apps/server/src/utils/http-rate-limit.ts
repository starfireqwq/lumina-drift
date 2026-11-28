import type { FastifyReply, FastifyRequest } from 'fastify';

export function getClientIp(request: FastifyRequest): string {
  return request.ip || request.raw.socket?.remoteAddress || 'unknown';
}

export function sendRateLimit(reply: FastifyReply, retryAfterSeconds: number): FastifyReply {
  return reply.header('Retry-After', String(retryAfterSeconds)).code(429).send({
    error: '嘗試次數過多，請稍後再試',
    code: 'RATE_LIMITED',
  });
}
