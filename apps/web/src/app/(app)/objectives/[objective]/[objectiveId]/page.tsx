import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { InstanceWorkspace } from '@/features/objectives/instances/instance-workspace';
import { OBJECTIVE_BY_SLUG, isObjectiveSlug } from '@/lib/objectives';

/** One objective instance. The id is validated by the API; the slug only selects the workspace frame. */
export async function generateMetadata({ params }: { params: Promise<{ objective: string }> }): Promise<Metadata> {
  const { objective } = await params;
  return { title: isObjectiveSlug(objective) ? OBJECTIVE_BY_SLUG[objective].title : 'Objective' };
}

export default async function Page({ params }: { params: Promise<{ objective: string; objectiveId: string }> }) {
  const { objective, objectiveId } = await params;
  if (!isObjectiveSlug(objective) || !/^[a-f\d]{24}$/i.test(objectiveId)) notFound();
  return <InstanceWorkspace slug={objective} id={objectiveId} />;
}
