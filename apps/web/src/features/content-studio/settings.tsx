'use client';

import { useState } from 'react';
import { CONTENT_PLATFORM_LABELS, CONTENT_PLATFORMS, type ContentPlatform } from '@mp/shared';
import type { ContentSettingsDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { useCsMutation, useSettings } from './api';
import { ContentNoAccess, ContentTabs, dateShort, Section, textarea } from './shared';

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);

export function BrandGuidelinesPage() {
  const { can } = useWorkspace();
  const settings = useSettings();
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  if (settings.isError)
    return (
      <PageContainer>
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      </PageContainer>
    );
  if (!settings.data) return <LoadingState />;
  return <Form key={settings.data.settings.version} s={settings.data.settings} />;
}

function Form({ s }: { s: ContentSettingsDto }) {
  const { can } = useWorkspace();
  const editable = can('content:settings_manage');
  const [f, setF] = useState({
    brandVoice: s.brandVoice ?? '',
    messagingRules: s.messagingRules.join('\n'),
    bannedPhrases: s.bannedPhrases.join('\n'),
    requiredDisclaimer: s.requiredDisclaimer ?? '',
    defaultLanguage: s.defaultLanguage,
    defaultCta: s.defaultCta ?? '',
    alwaysHashtags: s.alwaysHashtags.join(' '),
    timezone: s.timezone,
    brandColors: s.brandColors.join(' '),
    typography: s.typography ?? '',
    imageStyle: s.imageStyle ?? '',
    cadence: Object.fromEntries(CONTENT_PLATFORMS.map((p) => [p, String(s.cadence[p] ?? '')])) as Record<ContentPlatform, string>,
  });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const save = useCsMutation((body: unknown) => ({ path: '/settings', method: 'PUT', body }));
  return (
    <PageContainer>
      <PageHeader title="Brand guidelines" description="Reusable rules applied to every brief and generation: voice, messaging, banned phrases, disclaimers and hashtags. Brand guideline items in the Marketing Brain are used too." />
      <ContentTabs />
      {!editable && <Alert tone="info" className="mb-4">You can view the brand guidelines. Changing them needs the content settings permission.</Alert>}
      <form
        className="space-y-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setErrors(null);
          try {
            await save.mutateAsync({
              brandVoice: f.brandVoice,
              messagingRules: lines(f.messagingRules),
              bannedPhrases: lines(f.bannedPhrases),
              requiredDisclaimer: f.requiredDisclaimer,
              defaultLanguage: f.defaultLanguage || 'en',
              defaultCta: f.defaultCta,
              alwaysHashtags: f.alwaysHashtags.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean),
              cadence: Object.fromEntries(Object.entries(f.cadence).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])),
              timezone: f.timezone,
              brandColors: f.brandColors.split(/[\s,]+/).map((c) => c.trim()).filter(Boolean),
              typography: f.typography,
              imageStyle: f.imageStyle,
              version: s.version,
            });
          } catch (err) {
            setErrors(apiFormErrors(err));
          }
        }}
      >
        <fieldset disabled={!editable} className="space-y-5">
          <Section title="Voice and messaging" description={s.updatedAt ? `Last updated ${dateShort(s.updatedAt)}` : 'Not saved yet.'}>
            <div className="space-y-3">
              <Field label="Brand voice" error={errors?.fields.brandVoice}>{(p) => <textarea {...p} rows={3} maxLength={2000} className={textarea} value={f.brandVoice} onChange={(e) => setF({ ...f, brandVoice: e.target.value })} placeholder="e.g. Friendly, direct and practical. Avoid jargon." />}</Field>
              <Field label="Messaging rules (one per line)" error={errors?.fields.messagingRules}>{(p) => <textarea {...p} rows={4} className={textarea} value={f.messagingRules} onChange={(e) => setF({ ...f, messagingRules: e.target.value })} />}</Field>
              <Field label="Banned phrases (one per line)" hint="Generated content containing these is flagged before approval." error={errors?.fields.bannedPhrases}>{(p) => <textarea {...p} rows={3} className={textarea} value={f.bannedPhrases} onChange={(e) => setF({ ...f, bannedPhrases: e.target.value })} />}</Field>
              <Field label="Required disclaimer" hint="Appended to generated social captions." error={errors?.fields.requiredDisclaimer}>{(p) => <Input {...p} maxLength={500} value={f.requiredDisclaimer} onChange={(e) => setF({ ...f, requiredDisclaimer: e.target.value })} />}</Field>
            </div>
          </Section>
          <Section title="Defaults">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Default call to action" error={errors?.fields.defaultCta}>{(p) => <Input {...p} maxLength={200} value={f.defaultCta} onChange={(e) => setF({ ...f, defaultCta: e.target.value })} />}</Field>
              <Field label="Default language" error={errors?.fields.defaultLanguage}>{(p) => <Input {...p} maxLength={5} value={f.defaultLanguage} onChange={(e) => setF({ ...f, defaultLanguage: e.target.value })} />}</Field>
              <Field label="Always-include hashtags" hint="Space separated, up to 10" error={errors?.fields.alwaysHashtags}>{(p) => <Input {...p} value={f.alwaysHashtags} onChange={(e) => setF({ ...f, alwaysHashtags: e.target.value })} />}</Field>
              <Field label="Calendar time zone" error={errors?.fields.timezone}>{(p) => <Input {...p} maxLength={64} value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} />}</Field>
            </div>
          </Section>
          <Section title="Visual identity" description="Used when generating images: brand colours, typography direction and image style. Logos are never generated.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Brand colours" hint="Hex codes, e.g. #1A73E8 #F4B400" error={errors?.fields.brandColors}>{(p) => <Input {...p} value={f.brandColors} onChange={(e) => setF({ ...f, brandColors: e.target.value })} />}</Field>
              <Field label="Typography" error={errors?.fields.typography}>{(p) => <Input {...p} maxLength={200} value={f.typography} onChange={(e) => setF({ ...f, typography: e.target.value })} placeholder="e.g. bold geometric sans-serif headlines" />}</Field>
              <Field label="Image style" className="sm:col-span-2" error={errors?.fields.imageStyle}>{(p) => <textarea {...p} rows={2} maxLength={500} className={textarea} value={f.imageStyle} onChange={(e) => setF({ ...f, imageStyle: e.target.value })} placeholder="e.g. natural light photography of real people, warm tones" />}</Field>
            </div>
          </Section>
          <Section title="Posting cadence" description="Posts per week per platform, used by the calendar planner. Leave empty for platforms you do not use.">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {CONTENT_PLATFORMS.map((p) => (
                <Field key={p} label={CONTENT_PLATFORM_LABELS[p]}>{(props) => <Input {...props} type="number" min={0} max={28} value={f.cadence[p]} onChange={(e) => setF({ ...f, cadence: { ...f.cadence, [p]: e.target.value } })} />}</Field>
              ))}
            </div>
          </Section>
        </fieldset>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        {editable && <div className="flex justify-end"><Button type="submit" loading={save.isPending}>Save brand guidelines</Button></div>}
      </form>
    </PageContainer>
  );
}
