'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { HomeData } from '../../shared/types';
import { testConfig } from '../../plugin/gate/presets.mjs';
import { DATA_BASE, loadHome } from '../../lib/data';
import { useBench } from '../../lib/bench/state';
import Bench from '../bench/Bench';
import benchStyles from '../bench/bench.module.css';
import Presets from './Presets';
import Tape, { type TapeState } from './Tape';
import styles from './home.module.css';

const FALLBACK_CONFIG = testConfig('/work/toollib');

/** A response that is not shaped like HomeData is an error, not a crash later on. */
function isHomeData(x: unknown): x is HomeData {
  if (typeof x !== 'object' || x === null) return false;
  const h = x as Record<string, unknown>;
  return Array.isArray(h.tape) && typeof h.gateConfig === 'object' && h.gateConfig !== null && (h.blocked === null || typeof h.blocked === 'object') && h.blocked !== undefined;
}

export default function HomeView() {
  const [load, setLoad] = useState<TapeState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [editorsOpen, setEditorsOpen] = useState(false);
  const benchHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const ac = new AbortController();
    setLoad({ status: 'loading' });
    loadHome(ac.signal).then(
      (home) => {
        if (ac.signal.aborted) return;
        setLoad(isHomeData(home) ? { status: 'ready', home } : { status: 'error', message: 'home.json has an unexpected shape' });
      },
      (e: unknown) => {
        if (ac.signal.aborted) return;
        setLoad({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => ac.abort();
  }, [attempt]);

  // Editors start open on wide screens, collapsed on phones.
  useEffect(() => { setEditorsOpen(window.matchMedia('(min-width: 1100px)').matches); }, []);

  const home = load.status === 'ready' ? load.home : null;
  const b = useBench(home ? home.gateConfig : FALLBACK_CONFIG);

  const focusBench = () => { benchHeading.current?.focus(); };
  const tryIt = home?.blocked ? () => { void b.tryRecorded(home.blocked!).then(focusBench); } : null;
  const loadOverdue = home?.featureOverdue ? () => { b.loadOverdue(home.featureOverdue!); setEditorsOpen(true); } : null;
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const onPreset = useCallback((id: string) => { void b.preset(id); }, [b]);

  const tryButton = (
    <div>
      <div className={benchStyles.btnRow}>
        <button
          type="button" className={`${benchStyles.btn} ${benchStyles.btnPrimary}`} data-action="try-it"
          disabled={!tryIt || b.busy} onClick={tryIt ?? undefined}
          aria-describedby={!tryIt ? 'try-note' : undefined}
        >
          Try it yourself
        </button>
      </div>
      {!tryIt && (
        <p id="try-note" className={benchStyles.hint}>
          {load.status === 'loading' ? 'Waiting for the recorded tape.' : load.status === 'error' ? 'Needs the recorded tape, which did not load.' : 'There is no recorded deny to open in the bench.'}
        </p>
      )}
    </div>
  );

  const fixture = DATA_BASE !== '/data';
  const configNote = load.status === 'ready' ? null
    : load.status === 'loading' ? null
    : 'home.json did not load, so the bench uses the default gate config shipped in the plugin templates.';

  return (
    <div className={`wrap ${styles.page}`}>
      <div className={styles.intro}>
        <h1>For a Claude Code team that wants the agent held to a human-approved spec, with the rules enforced by hooks and not by prompts.</h1>
        <p className={styles.sub}>Below: a real call the gate denied in a recorded agent run, then a bench that runs the same gate on whatever you build.</p>
      </div>
      {fixture && (
        <p className={styles.banner} role="note">
          Fixture data: this build reads {DATA_BASE}/, not generated recordings. The tape below is not a real recording.
        </p>
      )}
      <noscript><p className={styles.banner}>The tape and the bench need JavaScript.</p></noscript>

      <div className={styles.grid}>
        <div className={styles.left}>
          <Tape state={load} onRetry={retry} action={tryButton} />
          {!home && tryButton}
          <Presets bench={b.bench} busy={b.busy} onPick={onPreset} />
        </div>

        <div className={styles.right}>
          <Bench
            headingRef={benchHeading} bench={b.bench} benchKey={b.benchKey} derived={b.derived} result={b.result} approveMsg={b.approveMsg}
            acIds={b.acIds} errors={b.errors} busy={b.busy} cryptoOk={b.cryptoOk}
            editorsOpen={editorsOpen} onEditorsToggle={setEditorsOpen} dispatch={b.dispatch}
            onEvaluate={() => { void b.evaluate(); }} onApprove={() => { void b.approve(); }}
            onLoadOverdue={loadOverdue} onReset={b.reset} configNote={configNote}
          />
        </div>
      </div>

    </div>
  );
}
