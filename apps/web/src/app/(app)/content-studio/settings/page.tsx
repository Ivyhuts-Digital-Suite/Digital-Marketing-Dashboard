import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { BrandGuidelinesPage } from '@/features/content-studio/settings';

export const metadata: Metadata = { title: 'Brand guidelines' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <BrandGuidelinesPage />
    </Suspense>
  );
}
