import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { StrategyListPage } from '@/features/ai/strategy';

export const metadata: Metadata = { title: 'Strategy' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <StrategyListPage />
    </Suspense>
  );
}
