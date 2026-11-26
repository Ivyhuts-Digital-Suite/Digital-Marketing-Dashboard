import type { Metadata } from 'next';
import { DiscoverPage } from '@/features/blogs/discover';

export const metadata: Metadata = { title: 'Blog opportunities' };

export default function Page() {
  return <DiscoverPage />;
}
