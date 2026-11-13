import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { BriefEditorPage } from '@/features/content-studio/briefs';

export const metadata: Metadata = { title: 'New brief' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <BriefEditorPage />
    </Suspense>
  );
}
