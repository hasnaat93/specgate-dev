import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Slice 0 probe, replaced by the run-viewer worker. Reads public/data/runs.json at build time.
export const dynamicParams = false;

export function generateStaticParams() {
  // Static export needs at least one param. With no recordings yet, build a placeholder page.
  try {
    const raw = readFileSync(join(process.cwd(), 'public', 'data', 'runs.json'), 'utf8');
    const ids = (JSON.parse(raw) as { id: string }[]).map((r) => ({ id: r.id }));
    return ids.length > 0 ? ids : [{ id: 'none' }];
  } catch {
    return [{ id: 'none' }];
  }
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <div className="wrap"><h1>Run {id}</h1></div>;
}
