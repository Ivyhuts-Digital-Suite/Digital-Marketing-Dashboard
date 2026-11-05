import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { MarketingOverviewPage } from '@/features/analytics/overview-page';

export const metadata: Metadata = { title: 'Marketing Analytics' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <MarketingOverviewPage />
    </Suspense>
  );
}
