import type { Metadata } from 'next';
import { BusinessPage } from '@/features/workflow/pages';

export const metadata: Metadata = { title: 'Business & Brand' };

export default function Page() {
  return <BusinessPage />;
}
