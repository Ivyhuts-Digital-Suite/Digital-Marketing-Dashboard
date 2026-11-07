import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { OptimizationPage } from '@/features/optimization/dashboard';

export const metadata: Metadata = { title: 'Optimization' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <OptimizationPage />
    </Suspense>
  );
}
