import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { AnalysisDetailPage } from '@/features/ai/analytics';

export const metadata: Metadata = { title: 'Analysis' };

export default async function Page({ params }: { params: Promise<{ analysisId: string }> }) {
  const { analysisId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(analysisId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <AnalysisDetailPage id={analysisId} />
    </Suspense>
  );
}
