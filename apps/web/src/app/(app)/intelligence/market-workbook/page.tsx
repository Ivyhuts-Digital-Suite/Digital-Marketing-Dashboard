import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { MarketWorkbookPage } from '@/features/intelligence/workbook';

export const metadata: Metadata = { title: 'Market workbook' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <MarketWorkbookPage />
    </Suspense>
  );
}
