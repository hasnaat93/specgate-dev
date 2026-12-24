import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

const title = 'specgate-dev: hold a Claude Code agent to an approved spec';
const description =
  'Hooks, not prompts, keep a Claude Code agent inside a human-approved spec. Try the gate in your browser. Synthetic data, portfolio project.';

export const metadata: Metadata = {
  title: { default: title, template: '%s | specgate-dev' },
  description,
  openGraph: { title, description, type: 'website' },
  twitter: { card: 'summary', title, description },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <header className="site-head">
          <div className="wrap">
            <Link className="brand" href="/" prefetch={false}>specgate-dev</Link>
            <nav aria-label="Main">
              <Link href="/" prefetch={false}>Try the gate</Link>
              <Link href="/runs/" prefetch={false}>Recorded runs</Link>
              <Link href="/plugin/" prefetch={false}>Plugin and evals</Link>
            </nav>
          </div>
        </header>
        <main id="main">{children}</main>
        <footer className="site-foot">
          <div className="wrap">Portfolio project by Hasnat Ahmed · synthetic data · source on GitHub</div>
        </footer>
      </body>
    </html>
  );
}
