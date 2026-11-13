import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { VideoListPage } from '@/features/content-studio/video';

export const metadata: Metadata = { title: 'Video Production' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <VideoListPage />
    </Suspense>
  );
}
