import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CalendarPage } from '@/features/content-studio/calendar';

export const metadata: Metadata = { title: 'Content calendar' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <CalendarPage />
    </Suspense>
  );
}
