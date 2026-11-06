import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ResearchListPage } from '@/features/ai/research';

export const metadata: Metadata = { title: 'Research' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ResearchListPage />
    </Suspense>
  );
}
