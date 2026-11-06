import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { DealDetailPage } from '@/features/crm/deals';

export const metadata: Metadata = { title: 'Deal' };

export default async function Page({ params }: { params: Promise<{ dealId: string }> }) {
  const { dealId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(dealId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <DealDetailPage id={dealId} />
    </Suspense>
  );
}
