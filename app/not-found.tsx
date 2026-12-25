import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Not found' };

export default function NotFound() {
  return (
    <div className="wrap page-pad">
      <h1>Not found</h1>
      <p>There is no page here. <Link href="/">Back to the gate</Link>.</p>
    </div>
  );
}
