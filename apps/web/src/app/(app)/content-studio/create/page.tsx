import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CreatePage } from '@/features/content-studio/create';

export const metadata: Metadata = { title: 'Create content' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CreatePage />
    </Suspense>
  );
}
