import { createHash } from 'node:crypto';
import { FastifyPluginAsync } from 'fastify';
import { canUserCreateLayer, isAttachmentHash, MAX_ATTACHMENT_BYTES, UserPayload } from '@atelier/shared';
import { getCanvasById, getCanvasMembership } from '../services/canvas.service';
import { listAttachments, readAttachment, saveAttachment } from '../services/attachment.service';
import { canReadCanvas } from './canvas.routes';

/** Layer attachments of a canvas: stored under their SHA-256, never changed, read by whoever may read the layers */
export const attachmentRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_ATTACHMENT_BYTES }, (_request, body, done) => done(null, body));

  fastify.get<{ Params: { id: string } }>('/:id/attachments', async (request, reply) => {
    const canvas = getCanvasById(request.params.id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;
    return reply.send({ hashes: listAttachments(canvas.id) });
  });

  fastify.get<{ Params: { id: string; hash: string } }>('/:id/attachments/:hash', async (request, reply) => {
    const canvas = getCanvasById(request.params.id);
    if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
    if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;
    const bytes = isAttachmentHash(request.params.hash) ? readAttachment(canvas.id, request.params.hash) : null;
    if (!bytes) return reply.code(404).send({ error: '圖層附件不存在' });
    return reply.type('application/octet-stream').header('X-Content-Type-Options', 'nosniff').send(bytes);
  });

  fastify.put<{ Params: { id: string; hash: string }; Body: Buffer }>('/:id/attachments/:hash', {
    preHandler: [fastify.authenticate],
    bodyLimit: MAX_ATTACHMENT_BYTES,
    handler: async (request, reply) => {
      const { id, hash } = request.params;
      const user = request.user as UserPayload;
      const canvas = getCanvasById(id);
      if (!canvas) return reply.code(404).send({ error: '畫布不存在' });
      if (!(await canReadCanvas(fastify, request, reply, canvas))) return reply;
      if (!canUserCreateLayer(user, getCanvasMembership(id, user.id))) {
        return reply.code(403).send({ error: '你沒有在此畫布編輯圖層的權限' });
      }
      const body = request.body;
      if (!Buffer.isBuffer(body) || !body.length || !isAttachmentHash(hash) || createHash('sha256').update(body).digest('hex') !== hash) {
        return reply.code(400).send({ error: '圖層附件內容不正確' });
      }
      if (!saveAttachment(id, hash, body, user.id)) {
        return reply.code(413).send({ error: '這張畫布的圖層附件已達容量上限' });
      }
      return reply.code(204).send();
    },
  });
};
