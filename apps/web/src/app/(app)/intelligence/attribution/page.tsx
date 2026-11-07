import { redirect } from 'next/navigation';

/** Spend-to-revenue attribution now lives in Advanced Analytics (M8). */
export default function Page() {
  redirect('/intelligence/advanced');
}
