import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { AiActivityPage } from '@/features/ai/activity';

export const metadata: Metadata = { title: 'AI activity' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <AiActivityPage />
    </Suspense>
  );
}
