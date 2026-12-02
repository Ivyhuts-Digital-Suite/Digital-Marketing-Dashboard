import type { Artifact } from '../objectives/artifact-approval';
import type { VideoProject } from '../video/models';

/** The artifact of a video objective: the rendered video of its project. */

/** The render a review looks at: the latest successful one. */
export function approvedRender(p: Pick<VideoProject, 'renders'>): number | null {
  for (let i = p.renders.length - 1; i >= 0; i -= 1) if (p.renders[i]!.status === 'SUCCEEDED') return i;
  return null;
}

/** Why the latest render no longer shows the work as it is, or null when it does. */
export function staleRender(p: VideoProject): string | null {
  const index = approvedRender(p);
  if (index === null) return null;
  const started = new Date(p.renders[index]!.startedAt).getTime();
  const changed: Array<[string, Date | null | undefined]> = [['script', p.script?.updatedAt], ['footage selection', p.ugc?.clipsUpdatedAt], ['composition', p.ugc?.composition?.updatedAt]];
  const newer = changed.find(([, at]) => at && new Date(at).getTime() > started);
  return newer ? `The ${newer[0]} changed after this video was rendered. Update the scenes if needed and render again before it is reviewed.` : null;
}

export function videoArtifact(p: VideoProject | null): Artifact | null {
  if (!p) return null;
  const submitted = [...p.review].reverse().find((r) => r.action === 'submit');
  return { refId: String(p._id), approved: p.status === 'APPROVED', pending: p.status === 'IN_REVIEW', submittedAt: submitted ? new Date(submitted.at) : null, published: p.publications.length > 0 };
}
