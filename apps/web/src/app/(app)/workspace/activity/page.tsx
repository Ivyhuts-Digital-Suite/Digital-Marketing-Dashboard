import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { SystemActivityPage } from '@/features/intelligence/system-activity';

export const metadata: Metadata = { title: 'System activity' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <SystemActivityPage />
    </Suspense>
  );
}
