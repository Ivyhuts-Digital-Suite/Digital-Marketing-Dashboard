import { model, Schema, type Types } from 'mongoose';
import { CHAT_CLAIM_KINDS, type ChatClaimKind } from '@mp/shared';
import { createSchema } from '../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../lib/mongoose/tenant-guard.plugin';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'PENDING' | 'DONE' | 'FAILED';
  createdAt: Date;
  taskId: Types.ObjectId | null;
  claims: Array<{ text: string; kind: ChatClaimKind; sourceIds: string[] }>;
  sources: Array<{ id: string; tool: string; label: string; range: { from: string; to: string } | null }>;
  links: string[];
  followUps: string[];
  actions: Array<{ type: string; label: string; title: string; objective: string; topic: string }>;
  meta: { provider: string; model: string; executionId: Types.ObjectId | null; generatedAt: Date; fallbackFrom: string | null } | null;
  error: string | null;
}

/**
 * A member's private conversation with the marketing assistant. Only the member who started
 * it can read it (answers were built within that member's permissions and record access).
 * Expires after a period of inactivity (TTL on `expiresAt`).
 */
export interface ChatConversation {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  userId: Types.ObjectId;
  title: string;
  messages: ChatMessage[];
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const messageSchema = new Schema<ChatMessage>(
  {
    id: { type: String, required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, default: '' },
    status: { type: String, enum: ['PENDING', 'DONE', 'FAILED'], required: true },
    createdAt: { type: Date, required: true },
    taskId: { type: Schema.Types.ObjectId, default: null },
    claims: { type: [new Schema({ text: String, kind: { type: String, enum: CHAT_CLAIM_KINDS }, sourceIds: [String] }, { _id: false })], default: [] },
    sources: { type: [new Schema({ id: String, tool: String, label: String, range: { type: new Schema({ from: String, to: String }, { _id: false }), default: null } }, { _id: false })], default: [] },
    links: { type: [String], default: [] },
    followUps: { type: [String], default: [] },
    actions: { type: Schema.Types.Mixed, default: () => [] },
    meta: { type: new Schema({ provider: String, model: String, executionId: { type: Schema.Types.ObjectId, default: null }, generatedAt: Date, fallbackFrom: { type: String, default: null } }, { _id: false }), default: null },
    error: { type: String, default: null },
  },
  { _id: false },
);

const conversationSchema = createSchema<ChatConversation>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  title: { type: String, required: true, maxlength: 120 },
  messages: { type: [messageSchema], default: [] },
  expiresAt: { type: Date, required: true },
});
conversationSchema.plugin(tenantGuardPlugin);
conversationSchema.index({ organizationId: 1, userId: 1, updatedAt: -1 });
conversationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const ChatConversationModel = model<ChatConversation>('ChatConversation', conversationSchema);
