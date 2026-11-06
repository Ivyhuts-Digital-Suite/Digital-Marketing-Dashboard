import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ResearchDetailPage } from '@/features/ai/research';

export const metadata: Metadata = { title: 'Research report' };

export default async function Page({ params }: { params: Promise<{ researchId: string }> }) {
  const { researchId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(researchId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <ResearchDetailPage id={researchId} />
    </Suspense>
  );
}
