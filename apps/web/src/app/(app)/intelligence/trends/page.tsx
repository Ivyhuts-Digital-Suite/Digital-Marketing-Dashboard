import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { TrendsPage } from '@/features/intelligence/trends';

export const metadata: Metadata = { title: 'Market trends' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <TrendsPage />
    </Suspense>
  );
}
