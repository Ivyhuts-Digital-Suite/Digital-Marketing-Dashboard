import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CrmOverviewPage } from '@/features/crm/activities';

export const metadata: Metadata = { title: 'CRM' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CrmOverviewPage />
    </Suspense>
  );
}
