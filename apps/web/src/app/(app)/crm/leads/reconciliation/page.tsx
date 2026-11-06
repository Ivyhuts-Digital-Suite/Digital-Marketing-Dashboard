import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ReconciliationPage } from '@/features/leads/reconciliation-page';

export const metadata: Metadata = { title: 'Lead reconciliation' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ReconciliationPage />
    </Suspense>
  );
}
