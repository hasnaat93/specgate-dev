import { useEffect, useRef, type ReactNode } from 'react';
import type { HomeData } from '../../shared/types';
import styles from './home.module.css';

type Blocked = HomeData['blocked'];

const pad = (n: number) => String(n).padStart(4, '0');
const callText = (b: NonNullable<Blocked>) => {
  const a = b.gateRow.action;
  return `${a.tool} ${a.command ?? a.paths[0] ?? ''}`.trim();
};

export type TapeState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; home: HomeData };

export default function Tape({ state, onRetry, action }: { state: TapeState; onRetry: () => void; action: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLLIElement>(null);
  const home = state.status === 'ready' ? state.home : null;
  const selectedIndex = home?.blocked?.eventIndex;

  // Scroll the selected line into view inside the tape only, never the page.
  useEffect(() => {
    const box = scroller.current;
    const row = selectedRef.current;
    if (!box || !row) return;
    box.scrollTop = Math.max(0, row.offsetTop - box.clientHeight / 2 + row.clientHeight / 2);
  }, [home, selectedIndex]);

  return (
    <>
      <section className={styles.tape} data-tape aria-labelledby="tape-h">
        <div className={styles.tapeHead}>
          <h2 id="tape-h">Gate tape</h2>
          {home?.blocked && <span className={styles.tapeRun}>run {home.blocked.runId}</span>}
        </div>
        <p className={styles.tapeLabel} style={{ margin: '0 0 8px' }}>Recorded run: the model&apos;s decisions and the gate&apos;s answers as stored</p>

        {state.status === 'loading' && (
          <div aria-busy="true" aria-label="Loading the recorded tape">
            <span className={styles.skelDark} style={{ width: '100%' }} />
            <span className={styles.skelDark} style={{ width: '92%' }} />
            <span className={styles.skelDark} style={{ width: '97%' }} />
            <span className={styles.skelDark} style={{ width: '70%' }} />
          </div>
        )}

        {state.status === 'error' && (
          <div className={styles.tapeError} role="alert">
            <p className={styles.tapeEmpty}>The recorded tape could not be loaded ({state.message}).</p>
            <div><button type="button" className={styles.retry} onClick={onRetry}>Try loading it again</button></div>
            <p className={styles.tapeNote}>The bench on this page still works without it.</p>
          </div>
        )}

        {home && home.tape.length > 0 && (
          <div className={styles.scroll} ref={scroller} tabIndex={0} role="region" aria-label="Gate tape, one line per tool call">
            <ol className={styles.rows}>
              {home.tape.map((t) => {
                const selected = t.eventIndex === selectedIndex;
                return (
                  <li
                    key={`${t.eventIndex}-${t.seq}`} ref={selected ? selectedRef : undefined}
                    className={`${styles.row} ${selected ? styles.rowSelected : ''}`}
                    aria-current={selected ? 'true' : undefined} data-selected={selected ? 'true' : 'false'}
                  >
                    <span className={styles.mark} aria-hidden="true">{selected ? '\u25B8' : ''}</span>
                    <span className={styles.seq}>{pad(t.seq)}</span>
                    <span className={styles.tool}>{t.tool}</span>
                    <span className={styles.target}>{t.target}</span>
                    <span className={`${styles.decision} ${t.decision === 'deny' ? styles.decisionDeny : styles.decisionAllow}`}>{t.decision === 'deny' ? 'DENY' : 'ALLOW'}</span>
                    <span className={styles.ruleId}>{t.rule}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
        {home && home.tape.length === 0 && <p className={styles.tapeEmpty}>The recorded run has no gate rows to show.</p>}
        {home && home.tape.length > 0 && <p className={styles.tapeNote}>The selected line is the call the gate denied.</p>}
      </section>

      {home && <Reason blocked={home.blocked} action={action} />}
    </>
  );
}

function Reason({ blocked, action }: { blocked: Blocked; action: ReactNode }) {
  if (!blocked) {
    return (
      <section className={styles.reasonPanel} aria-labelledby="reason-h">
        <h2 id="reason-h" style={{ fontSize: 18 }}>No source-write deny to show</h2>
        <p className={styles.noBlock}>No recorded run contains a source-write deny, so there is no blocked call to replay. The bench still works: use a preset or build an action.</p>
        {action}
      </section>
    );
  }
  const row = blocked.gateRow;
  return (
    <section className={styles.reasonPanel} aria-labelledby="reason-h" data-blocked-rule={row.rule}>
      <h2 id="reason-h" className="label" style={{ margin: '0 0 8px' }}>Why the gate stopped it</h2>
      <p className={styles.reasonHead}>
        <strong>{row.decision === 'deny' ? 'DENY' : 'ALLOW'}</strong>
        <span className={styles.rulePill}>{row.rule}</span>
      </p>
      <p className={styles.callLine}>{callText(blocked)}</p>
      <div className={styles.reasonAction}>{action}</div>
      <p className={styles.reasonText}>{row.reason}</p>
      {blocked.fallback && (
        <p className={styles.fallback}>
          Fallback: the skip-the-spec run has no source-write deny, so this example comes from run {blocked.runId}.
        </p>
      )}
      <p className={styles.provenance}>
        Run {blocked.runId}, event {blocked.eventIndex}. The model chose this call; the gate denied it when the run was made. The bench above runs the same gate on whatever you give it.
      </p>
    </section>
  );
}
