import type { Metadata } from 'next';
import { UgcDiscoverPage } from '@/features/videos/discover-ugc';

export const metadata: Metadata = { title: 'UGC opportunities' };

export default function Page() {
  return <UgcDiscoverPage />;
}
