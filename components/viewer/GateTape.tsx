'use client';
// The Gate tape: every tool call of the run as a stamped line, with the detail of the selected call.
import { useMemo } from 'react';
import type { RunData } from '../../shared/types';
import { RULES } from '../../plugin/gate/gate.mjs';
import type { RecheckResult } from '../../lib/viewer/recheck.mjs';
import { differenceText } from '../../lib/viewer/recheck.mjs';
import { actionTarget, shorten, stamp, stateSummary } from '../../lib/viewer/model.mjs';
import { LampTag, Notice } from './ui';
import s from './viewer.module.css';

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n... (${text.length - max} more characters)` : text;
}

function pretty(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2) ?? '';
  } catch {
    return '(not printable)';
  }
}

export default function GateTape({ run, result, selected, onSelect, whatIf }: {
  run: RunData;
  result: RecheckResult;
  selected: number | null;
  onSelect: (seq: number) => void;
  whatIf: boolean;
}) {
  const row = result.rows.find((r) => r.seq === selected) ?? null;
  const event = row ? run.events[row.eventIndex] : undefined;
  const use = useMemo(() => (row?.toolUseId ? run.events.find((e) => e.kind === 'tool_use' && e.toolUseId === row.toolUseId) : undefined), [run, row]);
  const out = useMemo(() => (row?.toolUseId ? run.events.find((e) => e.kind === 'tool_result' && e.toolUseId === row.toolUseId) : undefined), [run, row]);
  const info = row ? RULES.find((r) => r.id === row.recorded.rule) : undefined;
  const state = event?.gate ? stateSummary(event.gate.state) : null;
  const denied = result.rows.filter((r) => r.recorded.decision === 'deny').length;

  return (
    <div className={s.tapeInner} data-tape>
      <div className={s.tapeHead}>
        <h2>Gate tape</h2>
        <span className={s.tapeCount}>{result.total} calls, {denied} denied</span>
      </div>
      {result.rows.length === 0 ? (
        <Notice title="No tool calls were recorded for this run." />
      ) : (
        <ol className={s.tapeList} aria-label="Tool calls in recorded order">
          {result.rows.map((r) => {
            const ev = run.events[r.eventIndex];
            const target = actionTarget(ev?.gate?.action);
            return (
              <li key={r.seq}>
                <button type="button" className={s.tapeItem} data-tape-row={r.seq} aria-pressed={selected === r.seq} onClick={() => onSelect(r.seq)}>
                  <span className={s.stampLine}>
                    <span className={s.seq}>{stamp(r.seq)}</span>
                    <span className={s.tool}>{r.tool}</span>
                    <span className={`${s.verdict} ${r.recorded.decision === 'deny' ? s.deny : s.allow}`}>{r.recorded.decision.toUpperCase()}</span>
                    <span className={s.rule}>{r.recorded.rule}</span>
                  </span>
                  {target ? <span className={s.target}>{shorten(target)}</span> : null}
                  {r.differs ? <span className={s.differs}>{differenceText(r)}</span> : null}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {row ? (
        <section className={s.tapeDetail} aria-label={`Call ${stamp(row.seq)}`} data-tape-detail>
          <h3>{stamp(row.seq)} {row.tool} {row.recorded.decision.toUpperCase()} {row.recorded.rule}</h3>
          {info ? <p><b>{info.title}.</b> {info.description}</p> : null}
          <h4>Reason the agent saw</h4>
          <p>{row.recorded.reason}</p>
          {row.differs ? (
            <>
              <h4>{whatIf ? 'What-if result' : 'Live gate'}</h4>
              <p><LampTag state="check">{differenceText(row)}</LampTag></p>
              {row.live ? <p>{row.live.reason}</p> : null}
            </>
          ) : null}
          {state ? (
            <>
              <h4>State the hook saw</h4>
              {state.features.length === 0 ? <p>No feature under specs/.</p> : (
                <ul>{state.features.map((f) => <li key={f.name}>{f.name}: approval {f.status.toUpperCase()}, {f.acCount} criteria{f.openQuestions > 0 ? `, ${f.openQuestions} open questions` : ''}</li>)}</ul>
              )}
              <p className={s.tapeNote}>Tagged tests per AC: {state.testsByAc.length === 0 ? 'none' : state.testsByAc.map(([k, v]) => `${k}=${v}`).join(', ')}</p>
            </>
          ) : null}
          <h4>Action as the gate read it</h4>
          <pre>{clip(pretty(event?.gate?.action), 1500)}</pre>
          {use ? (
            <>
              <h4>Tool input as recorded</h4>
              <pre>{clip(pretty(use.input), 1500)}</pre>
            </>
          ) : null}
          {out ? (
            <>
              <h4>Tool result{out.isError ? ' (error)' : ''}</h4>
              <pre>{clip(out.output ?? '', 1500)}</pre>
            </>
          ) : null}
        </section>
      ) : result.rows.length > 0 ? (
        <p className={s.tapeNote}>Select a line to see the rule, the reason and the state.</p>
      ) : null}
    </div>
  );
}
