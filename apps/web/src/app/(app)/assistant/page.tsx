import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ChatPage } from '@/features/chat/chat';

export const metadata: Metadata = { title: 'Marketing Assistant' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ChatPage />
    </Suspense>
  );
}
