import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { LibraryPage } from '@/features/content-studio/library';

export const metadata: Metadata = { title: 'Content library' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <LibraryPage />
    </Suspense>
  );
}
