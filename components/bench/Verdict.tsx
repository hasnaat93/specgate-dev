import { GATE_SOURCE_URL, compareWithRecorded } from '../../lib/bench/logic.mjs';
import type { StoredResult } from '../../lib/bench/state';
import styles from './bench.module.css';

interface Props {
  result: StoredResult | null;
  benchKey: string;
  busy: boolean;
}

export default function Verdict({ result, benchKey, busy }: Props) {
  const value = result?.value;
  const outOfDate = result !== null && result.key !== benchKey;
  const cls = !value ? styles.verdictNone : !value.ok ? styles.verdictDeny : value.decision === 'allow' ? styles.verdictAllow : styles.verdictDeny;
  const compared = value ? compareWithRecorded(result.recorded, value) : null;

  return (
    <section className={`${styles.panel} ${styles.verdict} ${cls} ${styles.stickyVerdict} fade`} aria-labelledby="verdict-h" aria-busy={busy}>
      <h3 id="verdict-h" className={styles.panelTitle} tabIndex={-1}>Verdict</h3>
      <div aria-live="polite">
        {!value && (
          <>
            <p className={styles.empty}>Pick a preset or build an action</p>
            <p className={`${styles.small} ${styles.muted}`} style={{ margin: '4px 0 0' }}>The result, the rule that decided it and the state used appear here.</p>
          </>
        )}

        {value && !value.ok && (
          <div role="alert">
            <p className={styles.verdictWord}><strong className={styles.deny}>NOT EVALUATED</strong></p>
            {value.messages.map((m, i) => <p key={i} className={styles.reason}>{m}</p>)}
          </div>
        )}

        {value && value.ok && (
          <>
            {outOfDate && <p className={styles.stale}>OUT OF DATE: the inputs changed after this result. Press Evaluate again.</p>}
            <p className={styles.verdictWord}>
              <strong className={value.decision === 'allow' ? styles.allow : styles.deny} data-verdict={value.decision}>
                {value.decision === 'allow' ? 'ALLOW' : 'DENY'}
              </strong>
              <span className={styles.rule} data-rule={value.rule}>{value.rule}</span>
            </p>
            <p className={styles.reason}>{value.reason}</p>
            {compared && <p className={styles.note} data-same={compared.same ? 'yes' : 'no'}>{compared.text}</p>}
            <details className={styles.detailsBox}>
              <summary>State the gate used</summary>
              <pre className={styles.pre}>{JSON.stringify(value.state, null, 2)}</pre>
            </details>
            <details className={styles.detailsBox}>
              <summary>Action as the gate read it</summary>
              <pre className={styles.pre}>{JSON.stringify(value.action, null, 2)}</pre>
            </details>
          </>
        )}
      </div>
      <a className={styles.link} href={GATE_SOURCE_URL} target="_blank" rel="noopener noreferrer">Read the gate: plugin/gate/gate.mjs (opens GitHub)</a>
    </section>
  );
}
