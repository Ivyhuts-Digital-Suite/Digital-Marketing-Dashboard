import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { OptimizationRunPage } from '@/features/optimization/run';

export const metadata: Metadata = { title: 'Optimization analysis' };

export default async function Page({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(runId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <OptimizationRunPage id={runId} />
    </Suspense>
  );
}
