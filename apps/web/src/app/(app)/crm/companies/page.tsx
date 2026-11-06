import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CompaniesListPage } from '@/features/crm/companies';

export const metadata: Metadata = { title: 'Companies' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CompaniesListPage />
    </Suspense>
  );
}
