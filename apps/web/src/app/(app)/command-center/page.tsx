import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CommandCenterPage } from '@/features/intelligence/command-center';

export const metadata: Metadata = { title: 'Command Center' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CommandCenterPage />
    </Suspense>
  );
}
