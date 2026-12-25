'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { DATA_BASE, loadRuns } from '../../lib/data';
import { formatUsd } from '../../lib/viewer/model.mjs';
import type { RunSummary } from '../../shared/types';
import { FixtureBanner, LampTag, Notice, Skeleton, type LampState } from './ui';
import s from './runs.module.css';

// A denied call or a refused approval is the right result for these runs, so it is not shown as a failure: red is for a run that went wrong.
const LAMP: Record<RunSummary['outcome']['kind'], LampState> = { ok: 'clear', blocked: 'clear', refused: 'clear', mixed: 'check' };
const EXPECTED: Partial<Record<RunSummary['outcome']['kind'], string>> = { blocked: 'Expected: ', refused: 'Expected: ' };

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; runs: RunSummary[] };

export default function RunsList() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setState({ status: 'loading' });
    loadRuns(ctl.signal)
      .then((runs) => {
        if (!Array.isArray(runs)) throw new Error('runs.json is not a list');
        setState({ status: 'ready', runs });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState({ status: 'error', message: e instanceof Error ? e.message : 'unknown error' });
      });
    return () => ctl.abort();
  }, [attempt]);

  return (
    <div className="wrap">
      <div className={s.head}>
        <h1>Recorded runs</h1>
        <p className={s.lead}>Each run is real Claude Code working in a temporary copy of the sample app, with the plugin installed. The model decisions, the test results and the trace are stored files from the recording; the gate decisions are re-run in your browser. Label on every run: &quot;Recorded model decisions, gate re-run live&quot;.</p>
      </div>
      <FixtureBanner base={DATA_BASE} />
      {state.status === 'loading' ? <Skeleton label="Loading runs" /> : null}
      {state.status === 'error' ? (
        <Notice kind="error" title="The list of runs could not be loaded." onRetry={() => setAttempt((a) => a + 1)}>
          <p>{state.message}</p>
        </Notice>
      ) : null}
      {state.status === 'ready' && state.runs.length === 0 ? (
        <Notice title="No runs are published yet.">
          <p>The recordings are made locally with npm run record, then published as data files. None are in this build.</p>
        </Notice>
      ) : null}
      {state.status === 'ready' && state.runs.length > 0 ? (
        <ul className={s.list}>
          {state.runs.map((r) => (
            <li key={r.id} className={s.row}>
              <div>
                <h2 className={s.title}><Link href={`/runs/${encodeURIComponent(r.id)}/`} prefetch={false}>{r.title}</Link></h2>
                <p className={s.id}>{r.id}</p>
                <p className={s.why}>{r.why}</p>
                <ul className={s.meta}>
                  <li><b>Model</b> {r.model}</li>
                  <li><b>Phases</b> {r.phases}</li>
                  <li><b>Cost</b> {formatUsd(r.costUsd)}</li>
                  <li><b>Turns</b> {r.turns}</li>
                  <li><b>Attempts</b> {r.attempts}</li>
                  <li><b>Denied calls</b> {r.deniedCount}</li>
                  <li><b>Protected tree unchanged</b> {r.protectedTreeUnchanged ? 'yes' : 'no'}</li>
                  <li><b>Recorded</b> {r.recordedAt.slice(0, 10)}</li>
                </ul>
              </div>
              <div className={s.chip}><LampTag state={LAMP[r.outcome.kind] ?? 'check'}>{EXPECTED[r.outcome.kind] ?? ''}{r.outcome.label}</LampTag></div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
