import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CampaignDetailPage } from '@/features/analytics/campaign-detail-page';

export const metadata: Metadata = { title: 'Campaign' };

export default async function Page({ params }: { params: Promise<{ campaignId: string }> }) {
  const { campaignId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(campaignId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <CampaignDetailPage campaignId={campaignId} />
    </Suspense>
  );
}
