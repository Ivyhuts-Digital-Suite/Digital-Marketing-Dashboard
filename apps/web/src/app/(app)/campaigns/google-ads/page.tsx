import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { PlatformAnalyticsPage } from '@/features/analytics/platform-page';

export const metadata: Metadata = { title: 'Google Ads' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <PlatformAnalyticsPage provider="GOOGLE_ADS" />
    </Suspense>
  );
}
