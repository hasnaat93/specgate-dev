import styles from './bench.module.css';

export type LampStatus = 'held' | 'clear' | 'stale';

const LABEL: Record<LampStatus, string> = { held: 'HELD', clear: 'CLEAR', stale: 'STALE' };
const CLASS: Record<LampStatus, string> = { held: styles.lampHeld, clear: styles.lampClear, stale: styles.lampStale };
const MEANING: Record<LampStatus, string> = {
  held: 'no approval on record',
  clear: 'approval matches the current text',
  stale: 'the text changed after approval',
};

/** Signal lamp: shape plus label plus colour. HELD filled square, CLEAR outlined square with a tick, STALE square split diagonally. */
export default function Lamp({ status }: { status: LampStatus }) {
  return (
    <span className={`${styles.lamp} ${CLASS[status]} fade`} data-lamp={status} title={MEANING[status]}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
        {status === 'held' && <rect x="1" y="1" width="16" height="16" fill="currentColor" />}
        {status === 'clear' && (
          <>
            <rect x="1.5" y="1.5" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M4.5 9.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" />
          </>
        )}
        {status === 'stale' && (
          <>
            <rect x="1.5" y="1.5" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M2 2h14L2 16z" fill="currentColor" />
          </>
        )}
      </svg>
      <span>{LABEL[status]}</span>
      <span className="sr-only"> ({MEANING[status]})</span>
    </span>
  );
}
