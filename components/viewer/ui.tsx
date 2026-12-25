'use client';
// Shared pieces for the run viewer and the Plugin page. Lamp states are shape plus word plus colour:
// HELD = filled square (red), CLEAR = outlined square with a tick (green), CHECK = square split on the diagonal (amber).
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import s from './ui.module.css';

export type LampState = 'clear' | 'held' | 'check';
const WORDS: Record<LampState, string> = { clear: 'CLEAR', held: 'HELD', check: 'CHECK' };

export function Lamp({ state, size = 16 }: { state: LampState; size?: number }) {
  return (
    <svg className={`${s.lamp} ${s[state]} fade`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {state === 'held' ? <rect x="1" y="1" width="14" height="14" fill="currentColor" /> : null}
      {state === 'clear' ? (
        <>
          <rect x="1.5" y="1.5" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M4.5 8.5 7 11l4.5-5.5" fill="none" stroke="currentColor" strokeWidth="2" />
        </>
      ) : null}
      {state === 'check' ? (
        <>
          <polygon points="1.5,14.5 14.5,14.5 14.5,1.5" fill="currentColor" />
          <rect x="1.5" y="1.5" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" />
        </>
      ) : null}
    </svg>
  );
}

/** Lamp plus its word, so colour is never the only signal. */
export function LampTag({ state, children }: { state: LampState; children?: ReactNode }) {
  return (
    <span className={`${s.lampTag} ${s[state]}`}>
      <Lamp state={state} size={14} />
      <span>{children ?? WORDS[state]}</span>
    </span>
  );
}

export function Chips({ children, label }: { children: ReactNode; label?: string }) {
  return <ul className={s.chips} aria-label={label}>{children}</ul>;
}

export function Chip({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <li className={s.chip} title={title}>
      <span className={s.chipLabel}>{label}</span>
      <span className={s.chipValue}>{children}</span>
    </li>
  );
}

export function Mono({ children }: { children: ReactNode }) {
  return <span className={s.mono}>{children}</span>;
}

export function Notice({ kind = 'empty', title, children, onRetry }: { kind?: 'empty' | 'error' | 'check'; title?: string; children?: ReactNode; onRetry?: () => void }) {
  const cls = kind === 'error' ? s.noticeError : kind === 'check' ? s.noticeCheck : s.noticeEmpty;
  return (
    <div className={`${s.notice} ${cls}`} role={kind === 'error' ? 'alert' : 'status'}>
      {title ? <p className={s.noticeTitle}>{title}</p> : null}
      {children ? <div>{children}</div> : null}
      {onRetry ? (
        <p>
          <button type="button" className={s.button} onClick={onRetry}>Retry</button>
        </p>
      ) : null}
    </div>
  );
}

export function Skeleton({ label = 'Loading' }: { label?: string }) {
  return (
    <div className={s.skeleton} role="status" aria-busy="true" aria-label={label}>
      <div className={s.skeletonBar} />
      <div className={s.skeletonBar} />
      <div className={s.skeletonBar} />
      <div className={s.skeletonBar} />
    </div>
  );
}

/** A media query as a React value. Server snapshot is false, so the first paint is the phone layout. */
function mediaStore(minWidth: number) {
  const query = `(min-width: ${minWidth}px)`;
  return {
    subscribe(cb: () => void) {
      const m = window.matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    get: () => window.matchMedia(query).matches,
    server: () => false,
  };
}
const wideStore = mediaStore(1024);
/** Three-column run layout (rail, panel, tape). */
export const useIsWide = () => useSyncExternalStore(wideStore.subscribe, wideStore.get, wideStore.server);

/**
 * True while the element in `ref` is at least `min` px wide. The run page puts its panel between a 200 px rail and a 340 px tape,
 * so the viewport width says little about how much room a table has; the width of its own container does.
 */
export function useContainerWidth<E extends HTMLElement>(min: number): [RefObject<E | null>, boolean] {
  const ref = useRef<E>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWide(el.getBoundingClientRect().width >= min);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, wide];
}

/** A table with three or four columns needs about this much width; narrower containers get cards. */
export const TABLE_MIN_WIDTH = 820;

export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  /** Keep the cell on one line (short values such as counts, costs, reasons). */
  nowrap?: boolean;
}

/** A table on wide screens, a list of cards on phones. No horizontal page scroll. */
export function ResponsiveTable<T>({ columns, rows, rowKey, caption }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T, i: number) => string; caption: string }) {
  const [ref, roomy] = useContainerWidth<HTMLDivElement>(TABLE_MIN_WIDTH);
  if (!roomy) {
    const list = (
      <ul className={s.cards} aria-label={caption}>
        {rows.map((row, i) => (
          <li key={rowKey(row, i)} className={s.card}>
            <dl>
              {columns.map((c) => (
                <div key={c.key} className={s.cardRow}>
                  <dt>{c.label}</dt>
                  <dd>{c.render(row)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    );
    return (
      <div ref={ref}>
        {list}
      </div>
    );
  }
  return (
    <div ref={ref}>
      <div className={s.tableWrap}>
        <table className={s.table}>
          <caption className={s.srOnly}>{caption}</caption>
          <thead>
            <tr>{columns.map((c) => <th key={c.key} scope="col" className={c.nowrap ? s.nowrap : undefined}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={rowKey(row, i)}>{columns.map((c) => <td key={c.key} className={c.nowrap ? s.nowrap : undefined}>{c.render(row)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Banner shown when the pages read fixture data (a build with NEXT_PUBLIC_DATA_BASE other than /data). */
export function FixtureBanner({ base }: { base: string }) {
  if (base === '/data') return null;
  return (
    <Notice kind="check" title="Fixture data">
      <p>This build reads {base} instead of /data. Everything shown here is a synthetic fixture for UI work, not a recording or a result.</p>
    </Notice>
  );
}
