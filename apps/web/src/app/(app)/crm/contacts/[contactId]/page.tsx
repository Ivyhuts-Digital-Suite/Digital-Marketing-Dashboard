import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { ContactDetailPage } from '@/features/crm/contacts';

export const metadata: Metadata = { title: 'Contact' };

export default async function Page({ params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(contactId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <ContactDetailPage id={contactId} />
    </Suspense>
  );
}
