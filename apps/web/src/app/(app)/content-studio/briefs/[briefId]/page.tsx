import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { BriefEditorPage } from '@/features/content-studio/briefs';

export const metadata: Metadata = { title: 'Brief' };

export default async function Page({ params }: { params: Promise<{ briefId: string }> }) {
  const { briefId } = await params;
  return (
    <Suspense fallback={<LoadingState />}>
      <BriefEditorPage briefId={briefId} />
    </Suspense>
  );
}
