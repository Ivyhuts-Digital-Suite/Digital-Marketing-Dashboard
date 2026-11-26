'use client';

import { ObjectiveCenter } from '@/features/objectives/objective-center';

/**
 * The landing screen is the Objective Center. The workflow-aware overview (health, next best step,
 * lifecycle loop) remains in `features/workflow/overview` and the stage map is at /workflow;
 * the detailed daily view is at /command-center.
 */
export default function DashboardPage() {
  return <ObjectiveCenter />;
}
