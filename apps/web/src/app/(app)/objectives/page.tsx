import { redirect } from 'next/navigation';

/** The Objective Center is the dashboard; /objectives has no page of its own. */
export default function Page() {
  redirect('/dashboard');
}
