import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { AnalyticsIntelligencePage } from '@/features/ai/analytics';

export const metadata: Metadata = { title: 'Analytics Intelligence' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <AnalyticsIntelligencePage />
    </Suspense>
  );
}
