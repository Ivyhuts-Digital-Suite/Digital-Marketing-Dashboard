'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRightLeft, Lock } from 'lucide-react';
import { useState } from 'react';
import type { CompanyListItemDto, ConversionPreviewDto, ConversionResultDto, Paginated } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { TableSkeleton } from '@/components/ui/states';
import { useCrm, useCrmMutation } from './api';
import { COMMON_CURRENCIES } from './deals';
import { RecordLink } from './presentation';

/**
 * Lead → contact conversion (lead page). Shows the existing result when converted; otherwise lets
 * the member pick a new or matching contact, an optional company and an optional first deal.
 */
export function LeadConversionCard({ leadId, erased }: { leadId: string; erased: boolean }) {
  const { can } = useWorkspace();
  const preview = useCrm<ConversionPreviewDto>(erased ? null : `/leads/${leadId}/conversion-preview`, ['leads:read', 'contacts:read']);
  const [open, setOpen] = useState(false);
  if (!can('contacts:read') || erased) return null;
  return (
    <Card>
      <CardHeader title="CRM" description="Convert this lead into a contact (and optionally a company and deal). The lead and its attribution stay unchanged." />
      <div className="px-5 py-4 text-sm">
        {preview.isPending ? (
          <TableSkeleton rows={1} />
        ) : preview.isError ? (
          <p className="text-muted">CRM details are unavailable.</p>
        ) : preview.data.existingConversion ? (
          <dl className="space-y-1.5">
            <div className="flex gap-2"><dt className="w-20 text-muted">Contact</dt><dd><RecordLink type="contact" record={preview.data.existingConversion.contact} /></dd></div>
            {preview.data.existingConversion.company && <div className="flex gap-2"><dt className="w-20 text-muted">Company</dt><dd><RecordLink type="company" record={preview.data.existingConversion.company} /></dd></div>}
            {preview.data.existingConversion.deal && <div className="flex gap-2"><dt className="w-20 text-muted">Deal</dt><dd><RecordLink type="deal" record={preview.data.existingConversion.deal} /></dd></div>}
          </dl>
        ) : can('leads:update') && can('contacts:create') ? (
          <>
            {preview.data.contactMatches.length > 0 && <p className="mb-3 text-warning">{preview.data.contactMatches.length} matching contact(s) found — you can link to one instead of creating a duplicate.</p>}
            <Button size="sm" onClick={() => setOpen(true)}>
              <ArrowRightLeft className="size-3.5" aria-hidden /> Convert lead
            </Button>
          </>
        ) : (
          <p className="text-muted">Not converted yet.</p>
        )}
      </div>
      {preview.data && !preview.data.existingConversion && open && <ConvertDialog leadId={leadId} preview={preview.data} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function ConvertDialog({ leadId, preview, onClose }: { leadId: string; preview: ConversionPreviewDto; onClose: () => void }) {
  const router = useRouter();
  const { can } = useWorkspace();
  const companies = useCrm<Paginated<CompanyListItemDto>>('/companies?limit=100&sort=name&order=asc', 'companies:read');
  const firstAccessible = preview.contactMatches.find((m) => m.accessible);
  const [contactMode, setContactMode] = useState<string>(firstAccessible ? firstAccessible.id : 'new');
  const [companyMode, setCompanyMode] = useState<string>(preview.companyMatches[0]?.id ?? (preview.suggestedCompany.name && can('companies:create') ? 'new' : 'none'));
  const [company, setCompany] = useState({ name: preview.suggestedCompany.name ?? '', domain: preview.suggestedCompany.domain ?? '' });
  const [withDeal, setWithDeal] = useState(false);
  const [deal, setDeal] = useState({ title: `${preview.lead.company ?? preview.lead.name ?? 'New'} — opportunity`, amount: '', currency: 'USD', stageId: preview.defaultPipeline?.stages[0]?.id ?? '', expectedCloseDate: '' });
  const [error, setError] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const convert = useCrmMutation((body: Record<string, unknown>) => ({ path: `/leads/${leadId}/convert`, method: 'POST', body }));
  const hiddenMatch = preview.contactMatches.some((m) => !m.accessible);
  const submit = async () => {
    setError(null);
    try {
      const result = (await convert.mutateAsync({
        contact: contactMode === 'new' ? { mode: 'new' } : { mode: 'existing', contactId: contactMode },
        company: companyMode === 'none' ? { mode: 'none' } : companyMode === 'new' ? { mode: 'new', name: company.name, ...(company.domain && { domain: company.domain }) } : { mode: 'existing', companyId: companyMode },
        ...(withDeal && { deal: { title: deal.title, amount: deal.amount.trim() || null, currency: deal.currency, ...(preview.defaultPipeline && { pipelineId: preview.defaultPipeline.id }), ...(deal.stageId && { stageId: deal.stageId }), expectedCloseDate: deal.expectedCloseDate || null } }),
      })) as ConversionResultDto;
      onClose();
      router.push(result.deal?.accessible ? `/crm/deals/${result.deal.id}` : `/crm/contacts/${result.contact.id}`);
    } catch (e) {
      setError(apiFormErrors(e));
    }
  };
  return (
    <Dialog open onClose={onClose} size="lg" title="Convert lead" description={[preview.lead.name, preview.lead.email, preview.lead.company].filter(Boolean).join(' · ')}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), submit())}>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-sm font-medium">Contact</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="contact" checked={contactMode === 'new'} onChange={() => setContactMode('new')} /> Create a new contact
          </label>
          {preview.contactMatches.map((m) => (
            <label key={m.id} className="flex items-center gap-2 text-sm">
              <input type="radio" name="contact" disabled={!m.accessible} checked={contactMode === m.id} onChange={() => setContactMode(m.id)} />
              {m.accessible ? <>Link to <strong>{m.displayName}</strong> {m.email && <span className="text-muted">({m.email})</span>}</> : <span className="inline-flex items-center gap-1 text-subtle"><Lock className="size-3" aria-hidden /> A contact you can’t access</span>}
              <span className="text-xs text-muted">— {m.reason}</span>
            </label>
          ))}
          {hiddenMatch && <p className="text-xs text-muted">A matching contact belongs to someone else. Ask a manager to share it, or to convert this lead.</p>}
        </fieldset>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-sm font-medium">Company</legend>
          <Select aria-label="Company" value={companyMode} onChange={(e) => setCompanyMode(e.target.value)}>
            <option value="none">No company</option>
            {can('companies:create') && <option value="new">Create a new company</option>}
            {preview.companyMatches.map((c) => (
              <option key={c.id} value={c.id}>{c.name} — {c.reason}</option>
            ))}
            {companies.data?.items.filter((c) => !preview.companyMatches.some((m) => m.id === c.id)).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
          {companyMode === 'new' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Company name" error={error?.fields['company.name']}>{(p) => <Input {...p} required value={company.name} onChange={(e) => setCompany({ ...company, name: e.target.value })} />}</Field>
              <Field label="Domain" hint="From the lead’s email (free email providers are ignored)." error={error?.fields['company.domain']}>{(p) => <Input {...p} value={company.domain} onChange={(e) => setCompany({ ...company, domain: e.target.value })} />}</Field>
            </div>
          )}
        </fieldset>
        {can('deals:create') && (
          <fieldset className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={withDeal} onChange={(e) => setWithDeal(e.target.checked)} /> Also create a deal
            </label>
            {withDeal && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Deal title" className="sm:col-span-2">{(p) => <Input {...p} required value={deal.title} onChange={(e) => setDeal({ ...deal, title: e.target.value })} />}</Field>
                <Field label="Amount" error={error?.fields['deal.amount']}>{(p) => <Input {...p} inputMode="decimal" value={deal.amount} onChange={(e) => setDeal({ ...deal, amount: e.target.value })} placeholder="0.00" />}</Field>
                <Field label="Currency">{(p) => <Select {...p} value={deal.currency} onChange={(e) => setDeal({ ...deal, currency: e.target.value })}>{COMMON_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select>}</Field>
                {preview.defaultPipeline && (
                  <Field label={`Stage (${preview.defaultPipeline.name})`}>{(p) => <Select {...p} value={deal.stageId} onChange={(e) => setDeal({ ...deal, stageId: e.target.value })}>{preview.defaultPipeline!.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}</Field>
                )}
                <Field label="Expected close date">{(p) => <Input {...p} type="date" value={deal.expectedCloseDate} onChange={(e) => setDeal({ ...deal, expectedCloseDate: e.target.value })} />}</Field>
              </div>
            )}
          </fieldset>
        )}
        {error && (
          <Alert tone="danger">
            {error.message}
            {error.fields.contactId && <> <Link className="text-primary underline" href={`/crm/contacts/${error.fields.contactId}`}>Open the existing contact</Link></>}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={convert.isPending} disabled={companyMode === 'new' && !company.name.trim()}>Convert</Button>
        </div>
      </form>
    </Dialog>
  );
}
