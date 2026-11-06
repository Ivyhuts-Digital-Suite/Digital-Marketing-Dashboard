import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { MarketingBrainPage } from '@/features/ai/brain';

export const metadata: Metadata = { title: 'Marketing Brain' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <MarketingBrainPage />
    </Suspense>
  );
}
