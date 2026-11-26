import type { Metadata } from 'next';
import { LinkedInDiscoverPage } from '@/features/linkedin/discover';

export const metadata: Metadata = { title: 'LinkedIn opportunities' };

export default function Page() {
  return <LinkedInDiscoverPage />;
}
