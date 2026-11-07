import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ActionDetailPage } from '@/features/optimization/actions';

export const metadata: Metadata = { title: 'Optimization action' };

export default async function Page({ params }: { params: Promise<{ actionId: string }> }) {
  const { actionId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(actionId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <ActionDetailPage id={actionId} />
    </Suspense>
  );
}
