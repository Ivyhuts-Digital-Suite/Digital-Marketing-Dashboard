import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ServiceSettingsPage } from '@/features/settings/services';

export const metadata: Metadata = { title: 'Integration & AI settings' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ServiceSettingsPage />
    </Suspense>
  );
}
