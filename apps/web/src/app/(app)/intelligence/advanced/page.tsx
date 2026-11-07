import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { AdvancedAnalyticsPage } from '@/features/insights/advanced';

export const metadata: Metadata = { title: 'Advanced Analytics' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <AdvancedAnalyticsPage />
    </Suspense>
  );
}
