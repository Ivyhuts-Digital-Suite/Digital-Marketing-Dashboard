import type { Metadata } from 'next';
import { VideoDiscoverPage } from '@/features/videos/discover';

export const metadata: Metadata = { title: 'Video opportunities' };

export default function Page() {
  return <VideoDiscoverPage />;
}
