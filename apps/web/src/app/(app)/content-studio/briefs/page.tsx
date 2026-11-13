import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { BriefListPage } from '@/features/content-studio/briefs';

export const metadata: Metadata = { title: 'Content briefs' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <BriefListPage />
    </Suspense>
  );
}
