import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { BudgetPage } from '@/features/analytics/budget-page';

export const metadata: Metadata = { title: 'Budget Management' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <BudgetPage />
    </Suspense>
  );
}
