import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { LeadsListPage } from '@/features/leads/leads-list-page';

export const metadata: Metadata = { title: 'Leads' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <LeadsListPage />
    </Suspense>
  );
}
