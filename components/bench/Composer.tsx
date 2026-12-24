import type { Dispatch } from 'react';
import { COMPOSER_TOOLS, MAX_FIELD_CHARS, type BenchAction, type BenchState } from '../../lib/bench/logic.mjs';
import { formatCount } from '../../lib/bench/sizing.mjs';
import styles from './bench.module.css';

type FieldName = 'path' | 'command' | 'content';

interface Props {
  bench: BenchState;
  errors: { field: string; message: string }[];
  busy: boolean;
  dispatch: Dispatch<BenchAction>;
  onEvaluate: () => void;
}

function Counter({ n }: { n: number }) {
  return <span className={`${styles.counter} ${n > MAX_FIELD_CHARS ? styles.counterOver : ''}`}>{formatCount(n)} / {formatCount(MAX_FIELD_CHARS)}</span>;
}

export default function Composer({ bench, errors, busy, dispatch, onEvaluate }: Props) {
  const tools = COMPOSER_TOOLS.includes(bench.tool) ? COMPOSER_TOOLS : [bench.tool, ...COMPOSER_TOOLS];
  const isBash = bench.tool === 'Bash';
  const hasContent = bench.tool === 'Write' || bench.tool === 'Edit' || bench.tool === 'MultiEdit';
  const optionalPath = bench.tool === 'Glob' || bench.tool === 'Grep';
  const err = (f: FieldName) => errors.find((e) => e.field === f)?.message;
  const set = (name: FieldName) => (e: { target: { value: string } }) => dispatch({ type: 'field', name, value: e.target.value });

  return (
    <section className={styles.panel} aria-labelledby="composer-h">
      <h3 id="composer-h" className={styles.panelTitle}>Action to evaluate</h3>
      <form
        className={styles.form}
        onSubmit={(e) => { e.preventDefault(); onEvaluate(); }}
      >
        <div className={styles.field}>
          <label htmlFor="bench-tool">Tool</label>
          <select id="bench-tool" className={styles.select} value={bench.tool} onChange={(e) => dispatch({ type: 'field', name: 'tool', value: e.target.value })}>
            {tools.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>

        {isBash ? (
          <div className={styles.field}>
            <label htmlFor="bench-command">Command</label>
            <input
              id="bench-command" className={`${styles.input} ${styles.mono} ${err('command') ? styles.invalid : ''}`} type="text"
              value={bench.command} onChange={set('command')} spellCheck={false} autoComplete="off" autoCapitalize="off"
              aria-invalid={err('command') ? true : undefined} aria-describedby={err('command') ? 'err-command' : undefined}
            />
            {err('command') && <p id="err-command" className={styles.fieldError} role="alert">{err('command')}</p>}
            <p className={styles.hint}>Try <code>./mvnw -q test</code>, <code>git status --porcelain</code>, <code>ls</code>.</p>
          </div>
        ) : (
          <div className={styles.field}>
            <label htmlFor="bench-path">{optionalPath ? 'Path (optional, empty means the project root)' : 'Path (relative to the project root, or absolute)'}</label>
            <input
              id="bench-path" className={`${styles.input} ${styles.mono} ${err('path') ? styles.invalid : ''}`} type="text"
              value={bench.path} onChange={set('path')} spellCheck={false} autoComplete="off" autoCapitalize="off"
              aria-invalid={err('path') ? true : undefined} aria-describedby={err('path') ? 'err-path' : undefined}
            />
            {err('path') && <p id="err-path" className={styles.fieldError} role="alert">{err('path')}</p>}
          </div>
        )}

        {hasContent && (
          <div className={styles.field}>
            <label htmlFor="bench-content">{bench.tool === 'Write' ? 'Content (optional)' : 'New text (optional)'}</label>
            <textarea
              id="bench-content" className={`${styles.textarea} ${err('content') ? styles.invalid : ''}`} rows={4}
              value={bench.content} onChange={set('content')} spellCheck={false}
              aria-invalid={err('content') ? true : undefined} aria-describedby={err('content') ? 'err-content' : undefined}
            />
            <Counter n={bench.content.length} />
            {err('content') && <p id="err-content" className={styles.fieldError} role="alert">{err('content')}</p>}
          </div>
        )}

        <div className={styles.btnRow}>
          <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy}>Evaluate</button>
        </div>
      </form>
    </section>
  );
}
