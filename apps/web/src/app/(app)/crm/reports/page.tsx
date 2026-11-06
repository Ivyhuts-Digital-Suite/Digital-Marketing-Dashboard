import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { SalesReportsPage } from '@/features/crm/reports';

export const metadata: Metadata = { title: 'Sales reports' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <SalesReportsPage />
    </Suspense>
  );
}
