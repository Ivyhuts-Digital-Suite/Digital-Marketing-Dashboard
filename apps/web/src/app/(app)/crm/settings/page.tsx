import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CrmSettingsPage } from '@/features/crm/settings';

export const metadata: Metadata = { title: 'CRM settings' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CrmSettingsPage />
    </Suspense>
  );
}
