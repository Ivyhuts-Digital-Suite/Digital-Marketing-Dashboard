import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { AudiencePage } from '@/features/insights/audience';

export const metadata: Metadata = { title: 'Audience Intelligence' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <AudiencePage />
    </Suspense>
  );
}
