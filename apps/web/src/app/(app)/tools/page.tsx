import type { Metadata } from 'next';
import { ToolsPage } from '@/features/workflow/pages';

export const metadata: Metadata = { title: 'All tools' };

export default function Page() {
  return <ToolsPage />;
}
