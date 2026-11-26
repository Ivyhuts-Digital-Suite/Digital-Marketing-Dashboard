'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Bot, LoaderCircle, MessageSquare, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CHAT_CLAIM_LABELS, CHAT_LIMITS, type ChatClaimKind } from '@mp/shared';
import type { AiStatusDto, ChatConversationDto, ChatConversationListItemDto, ChatMessageDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useAi, useAiMutation } from '@/features/ai/api';
import { AiNoAccess, GenerationMeta } from '@/features/ai/shared';

const CLAIM_TONE: Record<ChatClaimKind, BadgeTone> = { FACT: 'success', CALCULATION: 'primary', RESEARCH: 'neutral', WORKBOOK: 'neutral', HYPOTHESIS: 'warning' };
const STARTERS = ['Why did my campaigns perform the way they did last month?', 'What are my competitors advertising?', 'Which market trends are relevant to my business?', 'What content should I publish next?', 'Which lead sources qualify best?', 'How do I use the Command Center?'];

/** Proposed workflows open the normal form pre-filled; the member reviews and confirms there. */
function actionHref(a: ChatMessageDto['actions'][number]) {
  const q = (o: Record<string, string>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  switch (a.type) {
    case 'CREATE_STRATEGY':
      return `/intelligence/strategy?${q({ new: '1', title: a.title, objective: a.objective })}`;
    case 'CREATE_BRIEF':
      return `/content-studio/briefs/new?${q({ topic: a.topic || a.title })}`;
    case 'PLAN_VIDEO':
      return `/content-studio/video?${q({ new: '1', title: a.title, topic: a.topic, objective: a.objective })}`;
    case 'SCAN_TRENDS':
      return `/intelligence/trends?${q({ topic: a.topic || a.title })}`;
  }
}

function Answer({ m, onFollowUp }: { m: ChatMessageDto; onFollowUp: (q: string) => void }) {
  if (m.status === 'PENDING') return <p className="flex items-center gap-2 text-sm text-muted" role="status"><LoaderCircle className="size-4 animate-spin" aria-hidden /> Looking up your data and writing the answer…</p>;
  if (m.status === 'FAILED') return <Alert tone="danger" title="No answer">{m.error ?? 'The assistant could not answer.'}</Alert>;
  return (
    <div className="space-y-3">
      <p className="whitespace-pre-wrap text-sm">{m.content}</p>
      {m.claims.length > 0 && (
        <ul className="space-y-1">
          {m.claims.map((c, i) => (
            <li key={i} className="flex flex-wrap items-start gap-2 text-sm">
              <Badge tone={CLAIM_TONE[c.kind]}>{CHAT_CLAIM_LABELS[c.kind]}</Badge>
              <span className="min-w-0 flex-1">{c.text}{c.sourceIds.length > 0 && <span className="text-xs text-muted"> [{c.sourceIds.join(', ')}]</span>}</span>
            </li>
          ))}
        </ul>
      )}
      {m.sources.length > 0 && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Sources ({m.sources.length})</summary>
          <ul className="mt-1 space-y-0.5">{m.sources.map((s) => <li key={s.id}><strong>{s.id}</strong> {s.label}{s.range ? ` · ${s.range.from} – ${s.range.to}` : ''}</li>)}</ul>
        </details>
      )}
      {m.links.length > 0 && <div className="flex flex-wrap gap-2">{m.links.map((l) => <Link key={l.href} href={l.href} className="text-sm text-primary hover:underline">{l.label}</Link>)}</div>}
      {m.actions.length > 0 && (
        <div className="rounded-lg border border-primary/20 bg-primary-soft p-3">
          <p className="mb-2 text-xs text-muted">Suggested next steps — nothing has been created. Review the details before confirming.</p>
          <div className="flex flex-wrap gap-2">{m.actions.map((a, i) => <Link key={i} href={actionHref(a)} className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary-hover">{a.label}</Link>)}</div>
        </div>
      )}
      {m.followUps.length > 0 && <div className="flex flex-wrap gap-2">{m.followUps.map((f) => <button key={f} type="button" onClick={() => onFollowUp(f)} className="rounded-full border border-border px-3 py-1 text-xs hover:bg-surface-hover">{f}</button>)}</div>}
      {m.meta && <GenerationMeta meta={m.meta} />}
    </div>
  );
}

export function ChatPage() {
  const { can } = useWorkspace();
  const [selected, setSelected] = useState<string | null>(null);
  // A page can hand over a question (?ask=). It only fills the box: the person reads it and chooses to send.
  const asked = useSearchParams().get('ask');
  const [draft, setDraft] = useState(() => (asked ? asked.slice(0, CHAT_LIMITS.maxMessageChars) : ''));
  const bottom = useRef<HTMLDivElement>(null);
  const status = useAi<AiStatusDto>('/ai/status', 'ai:read');
  const list = useAi<{ items: ChatConversationListItemDto[] }>('/chat/conversations', ['ai:read', 'ai:use']);
  const conv = useAi<{ conversation: ChatConversationDto }>(selected ? `/chat/conversations/${selected}` : null, ['ai:read', 'ai:use'], { refetchInterval: 1500 });
  const create = useAiMutation((content: string) => ({ path: '/chat/conversations', method: 'POST', body: { content } }));
  const send = useAiMutation((content: string) => ({ path: `/chat/conversations/${selected}/messages`, method: 'POST', body: { content } }));
  const remove = useAiMutation((id: string) => ({ path: `/chat/conversations/${id}`, method: 'DELETE' }));
  const messages = conv.data?.conversation.messages ?? [];
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);
  if (!can('ai:read') || !can('ai:use')) return <AiNoAccess title="Marketing Chat" />;
  const agent = status.data?.agents.find((a) => a.id === 'chat');
  const pending = messages.some((m) => m.status === 'PENDING');
  const busy = create.isPending || send.isPending || pending;
  const ask = (text: string) => {
    const content = text.trim();
    if (!content || busy) return;
    setDraft('');
    if (selected) send.mutate(content);
    else create.mutate(content, { onSuccess: (r) => setSelected((r as { conversation: { id: string } }).conversation.id) });
  };
  const error = create.error ?? send.error;
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Marketing Chat" description="Ask about your marketing, leads, pipeline, revenue, optimization and audiences. Answers use only data your role can see, cite their sources, and separate verified data from hypotheses. The assistant advises; it never changes campaigns or records." />
      {status.data?.testMode && <Alert tone="warning" className="mb-4" title="Test provider active — answers are not real AI output">The server runs with the deterministic test provider (development or review only).</Alert>}
      {agent && !agent.available && <Card className="mb-4"><EmptyState icon={Bot} title={agent.enabled ? 'No AI provider is configured' : 'Marketing Chat is disabled'} description={agent.reason ?? 'Configure an AI provider on the server to use the assistant.'} /></Card>}
      <div className="grid gap-5 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <Card className="h-fit">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold">Conversations</h2>
            <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>New</Button>
          </div>
          {list.isPending ? <LoadingState /> : !list.data?.items.length ? <p className="px-4 py-3 text-sm text-muted">No conversations yet.</p> : (
            <ul className="max-h-[60vh] divide-y divide-border overflow-y-auto">
              {list.data.items.map((c) => (
                <li key={c.id} className={`flex items-center gap-1 ${selected === c.id ? 'bg-surface-muted' : ''}`}>
                  <button type="button" onClick={() => setSelected(c.id)} className="min-w-0 flex-1 px-4 py-2.5 text-left" aria-current={selected === c.id ? 'true' : undefined}>
                    <span className="block truncate text-sm font-medium">{c.title}</span>
                    <span className="text-xs text-muted">{dateTimeShort(c.updatedAt)}</span>
                  </button>
                  <Button size="sm" variant="ghost" aria-label={`Delete ${c.title}`} onClick={() => remove.mutate(c.id, { onSuccess: () => selected === c.id && setSelected(null) })}><Trash2 className="size-3.5" aria-hidden /></Button>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-border px-4 py-2 text-xs text-muted">Conversations are private to you and deleted after {CHAT_LIMITS.retentionDays} days without activity.</p>
        </Card>
        <Card className="flex min-h-[28rem] flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4" aria-live="polite">
            {!selected ? (
              <div className="space-y-3">
                <EmptyState icon={MessageSquare} title="Ask a question" description="For example:" />
                <div className="flex flex-wrap justify-center gap-2">{STARTERS.map((s) => <button key={s} type="button" disabled={busy || (agent && !agent.available)} onClick={() => ask(s)} className="rounded-full border border-border px-3 py-1.5 text-sm hover:bg-surface-hover disabled:opacity-50">{s}</button>)}</div>
              </div>
            ) : conv.isPending ? <LoadingState /> : conv.isError ? <ErrorState error={conv.error} /> : (
              messages.map((m) => (
                <div key={m.id} className={m.role === 'user' ? 'ml-auto max-w-[85%] rounded-lg bg-primary/10 px-3 py-2 text-sm' : 'max-w-full rounded-lg border border-border px-4 py-3'}>
                  {m.role === 'user' ? <p className="whitespace-pre-wrap">{m.content}</p> : <Answer m={m} onFollowUp={ask} />}
                </div>
              ))
            )}
            <div ref={bottom} />
          </div>
          <form className="flex items-end gap-2 border-t border-border px-4 py-3" onSubmit={(e) => { e.preventDefault(); ask(draft); }}>
            <label className="sr-only" htmlFor="chat-input">Your question</label>
            <textarea id="chat-input" rows={2} maxLength={CHAT_LIMITS.maxMessageChars} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(draft); } }} placeholder="Ask about your marketing and sales data…" className="min-h-10 flex-1 resize-y rounded-md border border-border bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40" disabled={agent && !agent.available} />
            <Button type="submit" aria-label="Send" disabled={!draft.trim() || busy || (agent && !agent.available)} loading={create.isPending || send.isPending}><Send className="size-4" aria-hidden /></Button>
          </form>
          {error && <Alert tone="danger" className="mx-4 mb-3">{errorMessage(error)}</Alert>}
        </Card>
      </div>
    </PageContainer>
  );
}
