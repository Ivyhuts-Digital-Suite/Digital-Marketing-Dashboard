import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ContentOverviewPage } from '@/features/content-studio/overview';

export const metadata: Metadata = { title: 'Content Studio' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ContentOverviewPage />
    </Suspense>
  );
}
