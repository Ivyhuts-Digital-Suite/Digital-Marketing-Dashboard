'use client';

import type { ReactNode } from 'react';
import type { ObjectiveType } from '@mp/shared';
import type { ObjectiveDto, ObjectiveStepDto } from '@mp/types';

/**
 * Where specialised workspaces plug in. The generic step panel (notes, evidence, completion) is
 * what every step gets today. A later phase registers a component here, for a whole kind of step
 * (`surface: 'editor'`) or for one step of one objective type (`BLOG:creation`), and it replaces
 * the notes area inside the same frame: the rail, status, blockers, evidence, reviews and history
 * keep working unchanged. A surface reads the step and saves through `saveOutput`/`saveConfig`;
 * it never calls the API itself, so concurrency, history and invalidation stay in one place.
 *
 * Planned: blog editor ('editor' on BLOG:creation), video preview ('preview'), scene editor
 * (REMOTION_VIDEO:scene-planning), UGC upload and composition ('upload', 'editor'), campaign
 * builders ('builder'), keyword planner (GOOGLE_ADS:keyword-research).
 */
export interface StepSurfaceProps {
  objective: ObjectiveDto;
  step: ObjectiveStepDto;
  /** True when the member can edit and the objective is open. */
  editable: boolean;
  busy: boolean;
  saveOutput: (output: Record<string, unknown>, options?: { material?: boolean }) => Promise<void>;
  saveConfig: (config: Record<string, unknown>, options?: { material?: boolean }) => Promise<void>;
}

type Surface = NonNullable<ObjectiveStepDto['surface']>;

/** A surface is a render function: it returns the element for its own component (`(p) => <BlogEditor {...p} />`). */
export type SurfaceRenderer = (props: StepSurfaceProps) => ReactNode;

export const SURFACES_BY_KIND: Partial<Record<Surface, SurfaceRenderer>> = {};
export const SURFACES_BY_STEP: Partial<Record<`${ObjectiveType}:${string}`, SurfaceRenderer>> = {};

/**
 * Add-ons render in addition to the step's main area (generic notes or a specialised surface), for
 * every step of a kind. Shared capabilities such as research register here once and then work in
 * every objective's matching steps.
 */
export const ADDONS_BY_KIND: Partial<Record<Surface, SurfaceRenderer>> = {};

export function resolveAddon(step: Pick<ObjectiveStepDto, 'surface'>): SurfaceRenderer | null {
  return (step.surface ? ADDONS_BY_KIND[step.surface] : undefined) ?? null;
}

export function resolveSurface(type: ObjectiveType, step: Pick<ObjectiveStepDto, 'id' | 'surface'>): SurfaceRenderer | null {
  return SURFACES_BY_STEP[`${type}:${step.id}`] ?? (step.surface ? SURFACES_BY_KIND[step.surface] : undefined) ?? null;
}
