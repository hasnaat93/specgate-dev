import type { Dispatch, Ref } from 'react';
import type { BenchAction, BenchState } from '../../lib/bench/logic.mjs';
import type { ApproveMessage, Derived, StoredResult } from '../../lib/bench/state';
import Composer from './Composer';
import Editors from './Editors';
import StateStrip from './StateStrip';
import Verdict from './Verdict';
import styles from './bench.module.css';

export interface BenchProps {
  headingRef: Ref<HTMLHeadingElement>;
  bench: BenchState;
  benchKey: string;
  derived: Derived;
  result: StoredResult | null;
  approveMsg: ApproveMessage | null;
  acIds: string[];
  errors: { field: string; message: string }[];
  busy: boolean;
  cryptoOk: boolean;
  editorsOpen: boolean;
  onEditorsToggle: (open: boolean) => void;
  dispatch: Dispatch<BenchAction>;
  onEvaluate: () => void;
  onApprove: () => void;
  onLoadOverdue: (() => void) | null;
  onReset: () => void;
  configNote: string | null;
}

/** The model-free bench: state strip, action composer, verdict, editors. Same order as the phone layout. */
export default function Bench(p: BenchProps) {
  return (
    <section className={styles.bench} aria-labelledby="bench-h" id="bench">
      <div className={styles.benchHead}>
        <div>
          <h2 id="bench-h" ref={p.headingRef} tabIndex={-1}>Bench: run the gate yourself</h2>
          <p className={styles.lede}>Runs in this browser, with the same gate.mjs the hooks use. Nothing is sent anywhere. No model is involved.</p>
        </div>
      </div>
      {p.configNote && <p className={styles.note}>{p.configNote}</p>}
      <StateStrip
        bench={p.bench} derived={p.derived} acIds={p.acIds} cryptoOk={p.cryptoOk} approveMsg={p.approveMsg} busy={p.busy}
        dispatch={p.dispatch} onApprove={p.onApprove} onLoadOverdue={p.onLoadOverdue} onReset={p.onReset}
      />
      <Composer bench={p.bench} errors={p.errors} busy={p.busy} dispatch={p.dispatch} onEvaluate={p.onEvaluate} />
      <Verdict result={p.result} benchKey={p.benchKey} busy={p.busy} />
      <Editors bench={p.bench} errors={p.errors} open={p.editorsOpen} onToggle={p.onEditorsToggle} dispatch={p.dispatch} />
    </section>
  );
}
