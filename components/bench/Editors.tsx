import type { Dispatch } from 'react';
import { MAX_FIELD_CHARS, type BenchAction, type BenchState } from '../../lib/bench/logic.mjs';
import { formatCount } from '../../lib/bench/sizing.mjs';
import styles from './bench.module.css';

interface Props {
  bench: BenchState;
  errors: { field: string; message: string }[];
  open: boolean;
  onToggle: (open: boolean) => void;
  dispatch: Dispatch<BenchAction>;
}

function Editor({ id, label, field, value, error, dispatch }: {
  id: string; label: string; field: 'spec' | 'acceptance'; value: string; error?: string; dispatch: Dispatch<BenchAction>;
}) {
  const over = value.length > MAX_FIELD_CHARS;
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id} className={`${styles.textarea} ${error ? styles.invalid : ''}`} rows={12} spellCheck={false}
        value={value} onChange={(e) => dispatch({ type: 'field', name: field, value: e.target.value })}
        aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined}
      />
      <span className={`${styles.counter} ${over ? styles.counterOver : ''}`}>{formatCount(value.length)} / {formatCount(MAX_FIELD_CHARS)}</span>
      {error && <p id={`${id}-err`} className={styles.fieldError} role="alert">{error}</p>}
    </div>
  );
}

export default function Editors({ bench, errors, open, onToggle, dispatch }: Props) {
  const err = (f: string) => errors.find((e) => e.field === f)?.message;
  return (
    <details className={`${styles.panel} ${styles.editors}`} open={open} onToggle={(e) => onToggle((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        Editors: spec.md and acceptance.md
        {(err('spec') || err('acceptance')) && <span className={styles.deny}> (a field is too large)</span>}
      </summary>
      <div className={styles.editorsBody}>
        {bench.snapshot && (
          <p className={styles.note}>The state is a recorded snapshot (hashes only), so these are empty. Typing here, or loading a spec, replaces it with state built from your text.</p>
        )}
        <p className={styles.hint}>
          Format: <code>- R-1 [functional] text</code>, <code>- Q-1 [OPEN] question | proposed: assumption</code>, and <code>## AC-1 (covers R-1)</code> with Given, When, Then lines. Hashes are taken over the text after CRLF and trailing-space normalisation.
        </p>
        <Editor id="bench-spec" label="spec.md" field="spec" value={bench.spec} error={err('spec')} dispatch={dispatch} />
        <Editor id="bench-acceptance" label="acceptance.md" field="acceptance" value={bench.acceptance} error={err('acceptance')} dispatch={dispatch} />
      </div>
    </details>
  );
}
