// Typed loaders for the generated site data (public/data/*.json, written by scripts/build-data.mjs).
// Client components call these in an effect and show loading, empty and error states.
// For local UI work only, build with NEXT_PUBLIC_DATA_BASE=/data-fixture and put fixture JSON in public/data-fixture/
// (git-ignored). Hand-written data must never be placed in public/data/.
import type { HomeData, PluginData, RunData, RunSummary } from '../shared/types';

export const DATA_BASE: string = process.env.NEXT_PUBLIC_DATA_BASE ?? '/data';

export async function fetchJson<T>(name: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${DATA_BASE}/${name}`, { signal });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const loadHome = (signal?: AbortSignal) => fetchJson<HomeData>('home.json', signal);
export const loadRuns = (signal?: AbortSignal) => fetchJson<RunSummary[]>('runs.json', signal);
export const loadRun = (id: string, signal?: AbortSignal) => fetchJson<RunData>(`${encodeURIComponent(id)}.json`, signal);
export const loadPlugin = (signal?: AbortSignal) => fetchJson<PluginData>('plugin.json', signal);
