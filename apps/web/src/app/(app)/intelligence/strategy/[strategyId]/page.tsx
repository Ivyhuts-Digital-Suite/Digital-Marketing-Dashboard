import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { StrategyDetailPage } from '@/features/ai/strategy';

export const metadata: Metadata = { title: 'Strategy' };

export default async function Page({ params }: { params: Promise<{ strategyId: string }> }) {
  const { strategyId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(strategyId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <StrategyDetailPage id={strategyId} />
    </Suspense>
  );
}
