import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import RunViewer from '../../../components/viewer/RunViewer';

// Static export: one page per run listed in <data dir>/runs.json at build time. The data dir is public/data, or the folder
// named by NEXT_PUBLIC_DATA_BASE for a local build against fixtures. The run file itself is fetched in the browser.
export const dynamicParams = false;

export function generateStaticParams() {
  // Static export needs at least one param. With no recordings yet, build a placeholder page.
  try {
    const base = (process.env.NEXT_PUBLIC_DATA_BASE ?? '/data').replace(/^\/+/, '');
    const raw = readFileSync(join(process.cwd(), 'public', base, 'runs.json'), 'utf8');
    const ids = (JSON.parse(raw) as { id: string }[]).map((r) => ({ id: r.id }));
    return ids.length > 0 ? ids : [{ id: 'none' }];
  } catch {
    return [{ id: 'none' }];
  }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return {
    title: id === 'none' ? 'No recorded runs' : `Run ${id}`,
    description: 'One recorded Claude Code run under the specgate gate: stages, gate tape and a re-run of every gate decision.',
  };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RunViewer id={id} />;
}
