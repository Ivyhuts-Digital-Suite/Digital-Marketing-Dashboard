import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { LeadDetailPage } from '@/features/leads/lead-detail-page';

export const metadata: Metadata = { title: 'Lead' };

export default async function Page({ params }: { params: Promise<{ leadId: string }> }) {
  const { leadId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(leadId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <LeadDetailPage leadId={leadId} />
    </Suspense>
  );
}
