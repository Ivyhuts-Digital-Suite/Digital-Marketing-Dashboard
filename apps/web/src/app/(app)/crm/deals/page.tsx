import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { DealsListPage } from '@/features/crm/deals';

export const metadata: Metadata = { title: 'Deals' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <DealsListPage />
    </Suspense>
  );
}
