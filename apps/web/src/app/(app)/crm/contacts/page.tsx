import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ContactsListPage } from '@/features/crm/contacts';

export const metadata: Metadata = { title: 'Contacts' };

export default function Page() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ContactsListPage />
    </Suspense>
  );
}
