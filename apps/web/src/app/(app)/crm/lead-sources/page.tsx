import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { LeadSourcesPage } from '@/features/leads/lead-sources-page';

export const metadata: Metadata = { title: 'Lead sources' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <LeadSourcesPage />
    </Suspense>
  );
}
