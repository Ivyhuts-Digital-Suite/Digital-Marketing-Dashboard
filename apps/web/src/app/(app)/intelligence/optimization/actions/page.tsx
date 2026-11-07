import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ActionsPage } from '@/features/optimization/actions';

export const metadata: Metadata = { title: 'Approvals & history' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ActionsPage />
    </Suspense>
  );
}
