import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { RecommendationsPage } from '@/features/ai/analytics';

export const metadata: Metadata = { title: 'Recommendations' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <RecommendationsPage />
    </Suspense>
  );
}
