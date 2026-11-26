import type { Metadata } from 'next';
import { MetaDiscoverPage } from '@/features/meta-campaigns/discover';

export const metadata: Metadata = { title: 'Campaign opportunities' };

export default function Page() {
  return <MetaDiscoverPage />;
}
