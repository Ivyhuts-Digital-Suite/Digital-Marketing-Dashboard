import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ActivitiesPage } from '@/features/crm/activities';

export const metadata: Metadata = { title: 'Tasks & meetings' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ActivitiesPage />
    </Suspense>
  );
}
