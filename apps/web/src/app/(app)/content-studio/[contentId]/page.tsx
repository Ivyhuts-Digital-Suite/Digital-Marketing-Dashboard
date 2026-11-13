import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ItemPage } from '@/features/content-studio/item';

export const metadata: Metadata = { title: 'Content' };

export default async function Page({ params }: { params: Promise<{ contentId: string }> }) {
  const { contentId } = await params;
  return (
    <Suspense fallback={<LoadingState />}>
      <ItemPage contentId={contentId} />
    </Suspense>
  );
}
