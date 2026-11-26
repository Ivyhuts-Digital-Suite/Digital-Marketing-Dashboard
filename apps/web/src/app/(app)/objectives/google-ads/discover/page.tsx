import type { Metadata } from 'next';
import { GoogleDiscoverPage } from '@/features/google-campaigns/discover';

export const metadata: Metadata = { title: 'Search opportunities' };

export default function Page() {
  return <GoogleDiscoverPage />;
}
