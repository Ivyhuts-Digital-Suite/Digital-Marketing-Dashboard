import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { AllCampaignsPage } from '@/features/analytics/campaigns-page';

export const metadata: Metadata = { title: 'All Campaigns' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <AllCampaignsPage />
    </Suspense>
  );
}
