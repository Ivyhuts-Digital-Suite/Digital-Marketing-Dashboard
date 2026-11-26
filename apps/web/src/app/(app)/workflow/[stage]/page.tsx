import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { StagePage } from '@/features/workflow/pages';
import { STAGE_BY_ID, isStageId } from '@/lib/workflow';

export async function generateMetadata({ params }: { params: Promise<{ stage: string }> }): Promise<Metadata> {
  const { stage } = await params;
  return { title: isStageId(stage) ? STAGE_BY_ID[stage].title : 'Marketing workflow' };
}

export default async function Page({ params }: { params: Promise<{ stage: string }> }) {
  const { stage } = await params;
  if (!isStageId(stage)) notFound();
  return <StagePage id={stage} />;
}
