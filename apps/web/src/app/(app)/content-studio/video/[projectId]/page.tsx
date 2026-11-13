import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { VideoProjectPage } from '@/features/content-studio/video';

export const metadata: Metadata = { title: 'Video project' };

export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <Suspense fallback={<LoadingState />}>
      <VideoProjectPage projectId={projectId} />
    </Suspense>
  );
}
