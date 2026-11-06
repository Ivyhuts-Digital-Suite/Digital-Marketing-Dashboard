import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { NewLeadPage } from '@/features/leads/new-lead-page';

export const metadata: Metadata = { title: 'Add lead' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <NewLeadPage />
    </Suspense>
  );
}
