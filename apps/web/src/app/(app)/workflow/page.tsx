import type { Metadata } from 'next';
import { WorkflowPage } from '@/features/workflow/pages';

export const metadata: Metadata = { title: 'Marketing workflow' };

export default function Page() {
  return <WorkflowPage />;
}
