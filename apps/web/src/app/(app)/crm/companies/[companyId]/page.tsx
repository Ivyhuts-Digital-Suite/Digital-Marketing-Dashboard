import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { LoadingState } from '@/components/ui/states';
import { CompanyDetailPage } from '@/features/crm/companies';

export const metadata: Metadata = { title: 'Company' };

export default async function Page({ params }: { params: Promise<{ companyId: string }> }) {
  const { companyId } = await params;
  if (!/^[a-f0-9]{24}$/i.test(companyId)) notFound();
  return (
    <Suspense fallback={<LoadingState />}>
      <CompanyDetailPage id={companyId} />
    </Suspense>
  );
}
