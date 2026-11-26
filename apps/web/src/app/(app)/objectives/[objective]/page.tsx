import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ObjectiveWorkspace } from '@/features/objectives/workspace';
import { OBJECTIVE_BY_SLUG, OBJECTIVE_SLUGS, isObjectiveSlug } from '@/lib/objectives';

/** Only the six known objectives exist; anything else is a 404 rather than a blank workspace. */
export const dynamicParams = false;
export const generateStaticParams = () => OBJECTIVE_SLUGS.map((objective) => ({ objective }));

export async function generateMetadata({ params }: { params: Promise<{ objective: string }> }): Promise<Metadata> {
  const { objective } = await params;
  return { title: isObjectiveSlug(objective) ? OBJECTIVE_BY_SLUG[objective].title : 'Objective' };
}

export default async function Page({ params }: { params: Promise<{ objective: string }> }) {
  const { objective } = await params;
  if (!isObjectiveSlug(objective)) notFound();
  return <ObjectiveWorkspace slug={objective} />;
}
