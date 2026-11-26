import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SessionView } from '@/features/research/session-view';

export const metadata: Metadata = { title: 'Research' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-f\d]{24}$/i.test(id)) notFound();
  return <SessionView id={id} />;
}
