import { randomUUID } from 'node:crypto';
import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { AUDIT_ACTIONS, CHAT_LIMITS, CHAT_LINKS, PERMISSIONS, type ChatLinkKey } from '@mp/shared';
import type { ChatConversationDto, ChatMessageDto } from '@mp/types';
import { chatConversationCreateSchema, chatMessageSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { ChatConversationModel, type ChatConversation, type ChatMessage } from './models';

const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();
const expiry = () => new Date(Date.now() + CHAT_LIMITS.retentionDays * 86_400_000);
const titleOf = (text: string) => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

/** Marks answers whose AI task ended without producing one as failed (with the task's safe error). */
async function settlePending(conversation: ChatConversation): Promise<ChatConversation> {
  const pending = conversation.messages.filter((m) => m.status === 'PENDING' && m.taskId);
  if (!pending.length) return conversation;
  const tasks = await AiTaskModel.find({ organizationId: conversation.organizationId, _id: { $in: pending.map((m) => m.taskId) } }, { status: 1, error: 1 }).lean();
  let changed = false;
  for (const m of pending) {
    const t = tasks.find((x) => x._id.equals(m.taskId!));
    if (t && (t.status === 'FAILED' || t.status === 'CANCELLED')) {
      m.status = 'FAILED';
      m.error = t.error?.message ?? 'The assistant could not answer.';
      changed = true;
      await ChatConversationModel.updateOne({ _id: conversation._id, organizationId: conversation.organizationId, 'messages.id': m.id }, { $set: { 'messages.$.status': 'FAILED', 'messages.$.error': m.error } });
    }
  }
  return changed ? { ...conversation } : conversation;
}

function messageDto(m: ChatMessage): ChatMessageDto {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    status: m.status,
    createdAt: m.createdAt.toISOString(),
    taskId: m.taskId ? String(m.taskId) : null,
    claims: m.claims,
    sources: m.sources,
    links: m.links.filter((k): k is ChatLinkKey => k in CHAT_LINKS).map((k) => ({ ...CHAT_LINKS[k] })),
    followUps: m.followUps,
    actions: (m.actions ?? []) as ChatMessageDto['actions'],
    meta: m.meta ? { provider: m.meta.provider as ChatMessageDto['meta'] extends infer M ? (M extends { provider: infer P } ? P : never) : never, model: m.meta.model, executionId: m.meta.executionId ? String(m.meta.executionId) : null, contextVersion: null, generatedAt: m.meta.generatedAt.toISOString(), fallbackFrom: m.meta.fallbackFrom } : null,
    error: m.error,
  };
}

const conversationDto = (c: ChatConversation): ChatConversationDto => ({ id: String(c._id), title: c.title, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(), messages: c.messages.map(messageDto) });

/**
 * /api/v1/chat — Marketing Chat (M9). Conversations are private to the member; each answer is an
 * AI task (M6 orchestrator: permissions re-checked at run time, budgets, limits, audit).
 */
export function createChatRouter(ctx: AppContext, ai: AiModule) {
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(PERMISSIONS.AI_READ, PERMISSIONS.AI_USE));
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  const limiter: RequestHandler = createRateLimiter('chat-message', { windowMs: 60_000, limit: 15, keyGenerator: (req) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}` }, ctx.redis);

  const own = async (actor: AiActor, id: string) => {
    const c = await ChatConversationModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, userId: actor.userId }).lean<ChatConversation>();
    if (!c) throw Errors.notFound('Conversation');
    return settlePending(c);
  };

  /** Appends a question and a pending answer, then queues the AI task. */
  const ask = async (req: Request, actor: AiActor, conversation: ChatConversation, content: string) => {
    if (conversation.messages.some((m) => m.status === 'PENDING')) throw Errors.conflict('The assistant is still answering the previous question.');
    if (conversation.messages.length + 2 > CHAT_LIMITS.maxMessagesPerConversation) throw Errors.conflict('This conversation is full. Start a new one.');
    const now = new Date();
    const answerId = randomUUID().slice(0, 12);
    const pushed = await ChatConversationModel.updateOne(
      { _id: conversation._id, organizationId: conversation.organizationId, userId: actor.userId, 'messages.status': { $ne: 'PENDING' } },
      {
        $push: {
          messages: {
            $each: [
              { id: randomUUID().slice(0, 12), role: 'user', content, status: 'DONE', createdAt: now },
              { id: answerId, role: 'assistant', content: '', status: 'PENDING', createdAt: new Date(now.getTime() + 1) },
            ],
          },
        },
        $set: { expiresAt: expiry() },
      },
    );
    if (!pushed.modifiedCount) throw Errors.conflict('The assistant is still answering the previous question.');
    try {
      const task = await ai.orchestrator.submit(req, actor, 'CHAT', { conversationId: String(conversation._id), messageId: answerId });
      await ChatConversationModel.updateOne({ _id: conversation._id, organizationId: conversation.organizationId, 'messages.id': answerId }, { $set: { 'messages.$.taskId': task._id } });
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'The assistant is unavailable.';
      await ChatConversationModel.updateOne({ _id: conversation._id, organizationId: conversation.organizationId, 'messages.id': answerId }, { $set: { 'messages.$.status': 'FAILED', 'messages.$.error': message } });
      throw error;
    }
  };

  router.get('/conversations', async (req, res) => {
    const actor = actorOf(req);
    const items = await ChatConversationModel.find({ organizationId: actor.tenant.organizationId, userId: actor.userId }, { title: 1, updatedAt: 1, messages: { $slice: -1 } })
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean<ChatConversation[]>();
    const counts = await ChatConversationModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { organizationId: actor.tenant.organizationId, userId: actor.userId, _id: { $in: items.map((i) => i._id) } } }, { $project: { n: { $size: '$messages' } } }]);
    sendSuccess(res, { items: items.map((c) => ({ id: String(c._id), title: c.title, updatedAt: c.updatedAt.toISOString(), messageCount: counts.find((x) => x._id.equals(c._id))?.n ?? 0 })) });
  });

  router.post('/conversations', limiter, async (req, res) => {
    const actor = actorOf(req);
    const body = input.body(req, chatConversationCreateSchema);
    const total = await ChatConversationModel.countDocuments({ organizationId: actor.tenant.organizationId, userId: actor.userId });
    if (total >= CHAT_LIMITS.maxConversations) throw Errors.conflict('You have reached the maximum number of conversations. Delete older ones first.');
    const [created] = await ChatConversationModel.create([{ organizationId: actor.tenant.organizationId, userId: actor.userId!, title: body.content ? titleOf(body.content) : 'New conversation', messages: [] as ChatMessage[], expiresAt: expiry() }]);
    const c = created!.toObject();
    if (body.content) await ask(req, actor, c, body.content);
    sendSuccess(res, { conversation: conversationDto(await own(actor, String(c._id))) }, { status: 201 });
  });

  router.get('/conversations/:id', async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { conversation: conversationDto(await own(actor, input.params(req, idParam).id)) });
  });

  router.post('/conversations/:id/messages', limiter, async (req, res) => {
    const actor = actorOf(req);
    const c = await own(actor, input.params(req, idParam).id);
    const body = input.body(req, chatMessageSchema);
    if (!c.messages.length) await ChatConversationModel.updateOne({ _id: c._id, organizationId: c.organizationId }, { $set: { title: titleOf(body.content) } });
    await ask(req, actor, c, body.content);
    sendSuccess(res, { conversation: conversationDto(await own(actor, String(c._id))) }, { status: 202 });
  });

  router.delete('/conversations/:id', async (req, res) => {
    const actor = actorOf(req);
    const c = await own(actor, input.params(req, idParam).id);
    await ChatConversationModel.deleteOne({ _id: c._id, organizationId: actor.tenant.organizationId, userId: actor.userId });
    await ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.CHAT_CONVERSATION_DELETE, resourceType: 'ChatConversation', resourceId: c._id });
    sendSuccess(res, { deleted: true });
  });
  return router;
}
