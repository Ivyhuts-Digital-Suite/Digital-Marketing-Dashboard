import type { Metadata } from 'next';
import { ResearchHub } from '@/features/research/hub';

export const metadata: Metadata = { title: 'Research' };

export default function Page() {
  return <ResearchHub />;
}
