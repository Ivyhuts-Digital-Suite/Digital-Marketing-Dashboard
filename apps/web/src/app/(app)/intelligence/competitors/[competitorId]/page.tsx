import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CompetitorDetailPage } from '@/features/intelligence/competitors';

export const metadata: Metadata = { title: 'Competitor' };

export default async function Page({ params }: { params: Promise<{ competitorId: string }> }) {
  const { competitorId } = await params;
  return (
    <Suspense fallback={<LoadingState />}>
      <CompetitorDetailPage competitorId={competitorId} />
    </Suspense>
  );
}
