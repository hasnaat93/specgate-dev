'use client';
// The recorded events in order, as text. Rendered only when the visitor opens it.
import type { RunEvent } from '../../shared/types';
import s from './viewer.module.css';

function describe(e: RunEvent): string {
  switch (e.kind) {
    case 'tool_use': return `${e.tool ?? ''} ${typeof e.input === 'string' ? e.input : JSON.stringify(e.input ?? {})}`.slice(0, 400);
    case 'tool_result': return `${e.isError ? '(error) ' : ''}${e.output ?? ''}`.slice(0, 600);
    case 'gate': return e.gate ? `${e.gate.decision.toUpperCase()} ${e.gate.rule}: ${e.gate.reason}` : '(no row)';
    case 'approval': return e.approval ? `exit ${e.approval.exitCode}, ${e.approval.mode}: ${e.approval.stdout}` : '(no approval data)';
    case 'stop_gate': return e.stop ? (e.stop.blocked ? `blocked: ${e.stop.reason ?? ''}` : 'allowed') : '';
    default: return e.text ?? '';
  }
}

export default function Transcript({ events }: { events: RunEvent[] }) {
  return (
    <ol className={s.transcript} aria-label="Recorded events">
      {events.map((e) => (
        <li key={e.i}>
          <span className={s.tI}>{e.i}</span>
          <span className={s.tKind}>{e.phase} {e.kind.replace('_', ' ')}</span>
          <p className={s.tText}>{describe(e)}</p>
        </li>
      ))}
    </ol>
  );
}
