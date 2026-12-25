import { PRESETS, type Preset } from '../../lib/bench/logic.mjs';
import styles from './home.module.css';

function PresetButton({ p, currentId, busy, onPick }: { p: Preset; currentId: string | null; busy: boolean; onPick: (id: string) => void }) {
  const current = currentId === p.id;
  return (
    <li>
      <button
        type="button" className={`${styles.preset} ${current ? styles.presetCurrent : ''}`} disabled={busy}
        aria-current={current ? 'true' : undefined} data-preset={p.id} onClick={() => onPick(p.id)}
      >
        <span className={styles.presetLabel}>{p.label}</span>
        <span className={styles.presetBlurb}>{p.blurb}</span>
      </button>
    </li>
  );
}

export default function Presets({ currentId, busy, onPick }: { currentId: string | null; busy: boolean; onPick: (id: string) => void }) {
  const first = PRESETS.filter((p) => p.tier === 'first');
  const more = PRESETS.filter((p) => p.tier === 'more');
  return (
    <section className={styles.presets} aria-labelledby="presets-h">
      <h2 id="presets-h" className="label" style={{ margin: 0 }}>Presets: sets up the state, fills the action, evaluates</h2>
      <ul className={styles.presetList}>
        {first.map((p) => <PresetButton key={p.id} p={p} currentId={currentId} busy={busy} onPick={onPick} />)}
      </ul>
      <details className={styles.more}>
        <summary>More cases ({more.length})</summary>
        <ul className={styles.presetList} style={{ marginTop: 8 }}>
          {more.map((p) => <PresetButton key={p.id} p={p} currentId={currentId} busy={busy} onPick={onPick} />)}
        </ul>
      </details>
    </section>
  );
}
