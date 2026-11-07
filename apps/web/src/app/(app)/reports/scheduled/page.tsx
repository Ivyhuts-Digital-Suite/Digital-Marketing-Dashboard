import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ScheduledReportsPage } from '@/features/reports/schedules';

export const metadata: Metadata = { title: 'Scheduled Reports' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ScheduledReportsPage />
    </Suspense>
  );
}
