import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CompetitorsPage } from '@/features/intelligence/competitors';

export const metadata: Metadata = { title: 'Competitors' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CompetitorsPage />
    </Suspense>
  );
}
