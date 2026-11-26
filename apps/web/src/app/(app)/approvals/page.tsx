import type { Metadata } from 'next';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { ApprovalsCenter } from '@/features/workflow/approvals';

export const metadata: Metadata = { title: 'Approvals' };

export default function Page() {
  return (
    <PageContainer className="max-w-5xl">
      <PageHeader title="Approvals" description="Every pending decision in one place. Approving records your decision; consequential changes keep their own confirmation steps and are never executed silently." />
      <ApprovalsCenter />
    </PageContainer>
  );
}
