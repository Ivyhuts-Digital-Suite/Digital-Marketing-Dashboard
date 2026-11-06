import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { PipelineBoardPage } from '@/features/crm/pipeline-board';

export const metadata: Metadata = { title: 'Pipeline' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <PipelineBoardPage />
    </Suspense>
  );
}
