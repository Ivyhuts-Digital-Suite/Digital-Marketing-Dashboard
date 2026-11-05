import type { Metadata } from 'next';
import { AlertsPage } from '@/features/analytics/alerts';

export const metadata: Metadata = { title: 'Performance alerts' };

export default function Page() {
  return <AlertsPage />;
}
