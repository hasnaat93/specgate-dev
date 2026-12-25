import type { Dispatch } from 'react';
import type { FeatureState } from '../../plugin/gate/types';
import { featureStatus, type BenchAction, type BenchState } from '../../lib/bench/logic.mjs';
import type { ApproveMessage, Derived } from '../../lib/bench/state';
import Lamp from './Lamp';
import styles from './bench.module.css';

const ORIGIN_TEXT: Record<string, string> = {
  empty: 'Nothing loaded: no spec.md or acceptance.md yet.',
  sample: 'Text: built-in sample spec (invented for the presets, not a recording).',
  'feature-overdue': 'Text: the feature-overdue spec from the recorded run.',
  recorded: 'State: the snapshot the hook used in the recording. It holds hashes, not text. Load a spec or type one to replace it.',
};

const short = (h: string) => (h === '' ? 'missing' : h.slice(0, 8));

function FeatureRow({ f }: { f: FeatureState }) {
  const status = featureStatus(f);
  const a = f.approval;
  return (
    <li className={styles.feature}>
      <div className={styles.featureHead}>
        <span className={styles.mono}>specs/{f.name}/</span>
        <Lamp status={status} />
      </div>
      <div className={styles.chips}>
        <code className={styles.chip} title={f.specHash || 'spec.md is missing'}>spec.md {short(f.specHash)}</code>
        <code className={styles.chip} title={f.acHash || 'acceptance.md is missing'}>acceptance.md {short(f.acHash)}</code>
      </div>
      <p className={`${styles.small} ${styles.muted}`} style={{ margin: 0 }}>
        {status === 'held' && 'No approval on record.'}
        {status === 'clear' && `Approved by ${a?.by} (${a?.mode}). Both hashes match the current text.`}
        {status === 'stale' && `Approved by ${a?.by} (${a?.mode}), but the text changed since: the hashes no longer match.`}
        {` Lint: ${f.lint.errors} error${f.lint.errors === 1 ? '' : 's'}, ${f.lint.openQuestions} open question${f.lint.openQuestions === 1 ? '' : 's'}.`}
      </p>
    </li>
  );
}

interface Props {
  bench: BenchState;
  derived: Derived;
  acIds: string[];
  cryptoOk: boolean;
  approveMsg: ApproveMessage | null;
  busy: boolean;
  dispatch: Dispatch<BenchAction>;
  onApprove: () => void;
  onLoadOverdue: (() => void) | null;
  onReset: () => void;
}

export default function StateStrip({ bench, derived, acIds, cryptoOk, approveMsg, busy, dispatch, onApprove, onLoadOverdue, onReset }: Props) {
  const snap = bench.snapshot;
  return (
    <section className={`${styles.panel} ${styles.strip}`} aria-labelledby="strip-h">
      <h3 id="strip-h" className={styles.panelTitle}>State the gate sees</h3>
      <p className={styles.origin}>{ORIGIN_TEXT[bench.origin] ?? ORIGIN_TEXT.empty}</p>

      {!cryptoOk && (
        <p className={`${styles.note} ${styles.noteError}`} role="alert">
          WebCrypto is not available here, so the page cannot hash text. Browsers allow it only on https:// or http://localhost. You can still evaluate calls that need no spec state, and read recorded snapshots.
        </p>
      )}

      {derived.status === 'loading' && (
        <div aria-busy="true" aria-label="Computing hashes">
          <span className={`${styles.skel} ${styles.skelWide}`} />
          <span className={`${styles.skel} ${styles.skelMid}`} />
        </div>
      )}
      {derived.status === 'error' && <p className={`${styles.note} ${styles.noteError}`}>{derived.message}</p>}
      {derived.status === 'ready' && derived.state.features.length === 0 && (
        <p className={styles.small} style={{ margin: 0 }}>
          <Lamp status="held" /> <span>No feature under specs/: the gate sees no spec, so source and test writes are locked.</span>
        </p>
      )}
      {derived.status === 'ready' && derived.state.features.length > 0 && (
        <ul className={styles.featureList}>{derived.state.features.map((f) => <FeatureRow key={f.name} f={f} />)}</ul>
      )}

      {snap ? (
        <p className={`${styles.small} ${styles.muted}`} style={{ margin: 0 }}>
          Tagged tests in the recorded state: {Object.keys(snap.testsByAc).length === 0 ? 'none' : Object.entries(snap.testsByAc).map(([k, v]) => `${k} ${v}`).join(', ')}.
        </p>
      ) : (
        <fieldset className={styles.tests}>
          <legend>Tests exist for each criterion</legend>
          <p className={styles.hint}>You assert this; the live bench cannot run Java.</p>
          {acIds.length === 0 ? (
            <p className={`${styles.small} ${styles.muted}`} style={{ margin: '8px 0 0' }}>
              No criteria yet. Add &quot;## AC-1 (covers R-1)&quot; blocks to acceptance.md to get one toggle per criterion.
            </p>
          ) : (
            <div className={styles.toggleList}>
              {[...acIds].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map((ac) => (
                <label key={ac} className={styles.toggle}>
                  <input
                    type="checkbox"
                    checked={bench.tests[ac] === true}
                    onChange={(e) => dispatch({ type: 'test', ac, value: e.target.checked })}
                  />
                  <span>{ac}</span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
      )}

      <div className={styles.btnRow}>
        <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={onApprove} disabled={busy || !cryptoOk}>
          Approve current text
        </button>
        {onLoadOverdue ? (
          <button type="button" className={styles.btn} onClick={onLoadOverdue}>Load the feature-overdue spec</button>
        ) : (
          <button type="button" className={styles.btn} disabled aria-describedby="overdue-missing">Load the feature-overdue spec</button>
        )}
        <button type="button" className={`${styles.btn} ${styles.btnQuiet}`} onClick={onReset}>Reset bench</button>
      </div>
      {!onLoadOverdue && (
        <p id="overdue-missing" className={`${styles.hint}`}>The recorded feature-overdue spec is not in the page data (it needs home.json). The presets use a built-in sample spec.</p>
      )}
      <p className={styles.hint}>Approving records a hash of the normalised spec.md and acceptance.md, by &quot;visitor&quot;, mode &quot;human&quot;. It is refused while lint has errors or a question is still [OPEN], like the CLI.</p>

      <div aria-live="polite">
        {approveMsg && (
          <p className={`${styles.note} ${approveMsg.kind === 'ok' ? styles.noteOk : styles.noteError}`}>
            {approveMsg.kind === 'refused' && <strong>Approval refused. </strong>}
            {approveMsg.lines.map((l, i) => <span key={i} style={{ display: 'block' }}>{l}</span>)}
          </p>
        )}
      </div>
    </section>
  );
}
