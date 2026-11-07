import { notFound } from 'next/navigation';

/** Creative analysis is not part of the platform; the route intentionally does not exist. */
export default function Page() {
  notFound();
}
