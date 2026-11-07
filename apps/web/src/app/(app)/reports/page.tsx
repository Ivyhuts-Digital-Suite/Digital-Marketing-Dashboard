import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ReportsPage } from '@/features/reports/builder';

export const metadata: Metadata = { title: 'Reports' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ReportsPage />
    </Suspense>
  );
}
