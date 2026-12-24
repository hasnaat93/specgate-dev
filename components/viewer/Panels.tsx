'use client';
// Text panels of the run viewer. Every recorded string is rendered as React text; nothing is turned into HTML.
import { useMemo, useState } from 'react';
import type { RunData } from '../../shared/types';
import {
  APPROVAL_LABEL, SCRIPTED_ANSWERS_LABEL, approvalOutcome, parseBlocks, parseRunSpec, parseTasks, requirementsOf, splitInline,
} from '../../lib/viewer/model.mjs';
import { Chip, Chips, LampTag, Notice } from './ui';
import s from './viewer.module.css';

function Inline({ text }: { text: string }) {
  return (
    <>
      {splitInline(text).map((p, i) => (p.code ? <code key={i}>{p.text}</code> : <span key={i}>{p.text}</span>))}
    </>
  );
}

/** Headings, bullets, code fences and paragraphs from a markdown file, as React elements. */
export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const out: React.ReactNode[] = [];
  let items: string[] = [];
  const flush = (key: number) => {
    if (items.length > 0) {
      const list = items;
      out.push(<ul key={`ul${key}`}>{list.map((t, i) => <li key={i}><Inline text={t} /></li>)}</ul>);
      items = [];
    }
  };
  blocks.forEach((b, i) => {
    if (b.type === 'li') {
      items.push(b.text);
      return;
    }
    flush(i);
    if (b.type === 'h1') out.push(<h3 key={i}><Inline text={b.text} /></h3>);
    else if (b.type === 'h2' || b.type === 'h3') out.push(<h4 key={i}><Inline text={b.text} /></h4>);
    else if (b.type === 'code') out.push(<pre key={i} className={s.pre}>{b.text}</pre>);
    else out.push(<p key={i}><Inline text={b.text} /></p>);
  });
  flush(blocks.length);
  return <div className={s.md}>{out}</div>;
}

export function RawText({ text }: { text: string }) {
  return <pre className={s.pre}>{text}</pre>;
}

export function RequestPanel({ run }: { run: RunData }) {
  const prompts = run.events.filter((e) => e.kind === 'user_prompt');
  return (
    <>
      <p className={s.panelNote}>The ticket the agent was given, as stored in the sample app.</p>
      <RawText text={run.files.ticket} />
      {prompts.length > 0 ? (
        <>
          <h3>Phase prompts</h3>
          {prompts.map((p) => (
            <details key={p.i} className={s.file}>
              <summary>Prompt for phase {p.phase}</summary>
              <div className={s.fileBody}><RawText text={p.text ?? ''} /></div>
            </details>
          ))}
        </>
      ) : null}
    </>
  );
}

export function QuestionsPanel({ run }: { run: RunData }) {
  const { spec } = useMemo(() => parseRunSpec(run), [run]);
  if (!spec) return null;
  return (
    <>
      <p className={s.panelNote}>Read from the final spec.md of this run, so each question shows the state it ended in.</p>
      <h3>Questions</h3>
      {spec.questions.length === 0 ? <p className={s.dim}>The spec has no questions.</p> : (
        <ul className={s.rows}>
          {spec.questions.map((q) => (
            <li key={q.id}>
              <span className={s.id}>{q.id}</span>
              <div>
                <span className={s.qState}><LampTag state={q.status === 'OPEN' ? 'held' : 'clear'}>{q.status}</LampTag></span>
                <div>{q.text}</div>
              </div>
              {q.proposed ? <p className={s.qMeta}><b>Proposed assumption:</b> {q.proposed}</p> : null}
              {q.answer ? <p className={s.qMeta}><b>Answer:</b> {q.answer}</p> : null}
            </li>
          ))}
        </ul>
      )}
      <h3>Assumptions</h3>
      {spec.assumptions.length === 0 ? <p className={s.dim}>The spec lists no assumptions.</p> : (
        <ul className={s.rows}>
          {spec.assumptions.map((a) => (
            <li key={a.id}><span className={s.id}>{a.id}</span><div>{a.text}</div></li>
          ))}
        </ul>
      )}
    </>
  );
}

export function AnswersPanel({ run }: { run: RunData }) {
  return (
    <>
      <p className={s.statement}>This file holds {SCRIPTED_ANSWERS_LABEL}.</p>
      <Markdown text={run.files.answers ?? ''} />
    </>
  );
}

export function SpecPanel({ run }: { run: RunData }) {
  const [raw, setRaw] = useState(false);
  const { spec, acceptance } = useMemo(() => parseRunSpec(run), [run]);
  return (
    <>
      <button type="button" className={s.toggle} aria-pressed={raw} onClick={() => setRaw((v) => !v)}>
        {raw ? 'Show parsed lists' : 'Show raw text'}
      </button>
      {raw ? (
        <>
          <h3>spec.md</h3>
          <RawText text={run.files.spec ?? ''} />
          <h3>acceptance.md</h3>
          <RawText text={run.files.acceptance ?? ''} />
        </>
      ) : (
        <>
          <h3>Requirements</h3>
          <ul className={s.rows}>
            {(spec?.requirements ?? []).map((r) => (
              <li key={r.id}><span className={s.id}>{r.id}</span><div><span className={s.kind}>{r.kind}</span>{r.text}</div></li>
            ))}
          </ul>
          <h3>Acceptance criteria</h3>
          {(acceptance?.criteria ?? []).map((c) => (
            <article key={c.id} className={s.ac}>
              <h4>
                <span className={s.id}>{c.id}</span>
                <span className={s.chipRow}>{c.covers.map((r) => <span key={r} className={s.tag}>covers {r}</span>)}</span>
              </h4>
              <ul className={s.gwt}>
                {(['given', 'when', 'then'] as const).flatMap((k) => c[k].map((line, i) => (
                  <li key={`${k}${i}`}><span className={s.gwtWord}>{i === 0 ? k : 'and'}</span><span>{line}</span></li>
                )))}
              </ul>
            </article>
          ))}
        </>
      )}
    </>
  );
}

export function ApprovalPanel({ run }: { run: RunData }) {
  const { kind, event } = approvalOutcome(run);
  const a = event?.approval;
  if (!a) return null;
  return (
    <>
      <p className={s.statement}>
        {a.mode === 'scripted'
          ? `This approval was ${APPROVAL_LABEL}. No person approved it.`
          : `Approval mode: ${a.mode}.`}
      </p>
      <p>
        <LampTag state={kind === 'approved' ? 'clear' : 'held'}>
          {kind === 'approved' ? 'Approved' : `Refused, exit code ${a.exitCode}`}
        </LampTag>
      </p>
      <Chips label="Approval details">
        <Chip label="by">{a.by}</Chip>
        <Chip label="mode">{a.mode}</Chip>
        <Chip label="exit code">{String(a.exitCode)}</Chip>
      </Chips>
      <h3>Output of specgate approve</h3>
      <RawText text={a.stdout || '(no output)'} />
      {a.specHash || a.acHash ? (
        <>
          <h3>Hashes the approval is bound to</h3>
          <dl>
            <dt className="label">spec.md</dt><dd><code>{a.specHash ?? '(none)'}</code></dd>
            <dt className="label">acceptance.md</dt><dd><code>{a.acHash ?? '(none)'}</code></dd>
          </dl>
        </>
      ) : null}
      {run.files.approvals ? (
        <details className={s.file}>
          <summary>approvals.json as stored</summary>
          <div className={s.fileBody}><RawText text={run.files.approvals} /></div>
        </details>
      ) : null}
    </>
  );
}

export function DesignPanel({ run }: { run: RunData }) {
  return <Markdown text={run.files.design ?? ''} />;
}

export function TasksPanel({ run }: { run: RunData }) {
  const { acceptance } = useMemo(() => parseRunSpec(run), [run]);
  const tasks = useMemo(() => parseTasks(run.files.tasks), [run]);
  if (tasks.length === 0) return <RawText text={run.files.tasks ?? ''} />;
  return (
    <>
      <p className={s.panelNote}>Each task names the acceptance criteria it serves. Requirement ids are read from acceptance.md.</p>
      <ul className={s.rows}>
        {tasks.map((t) => (
          <li key={t.id}>
            <span className={s.id}>{t.id}</span>
            <div>
              <LampTag state={t.done ? 'clear' : 'held'}>{t.done ? 'done' : 'open'}</LampTag>
              <div>{t.text}</div>
              <div className={s.chipRow}>
                {t.acs.map((ac) => <span key={ac} className={s.tag}>{ac}</span>)}
                {requirementsOf(acceptance, t.acs).map((r) => <span key={r} className={s.tag}>{r}</span>)}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <Notice><p>The checkboxes are the state at the end of the run, as the agent left tasks.md.</p></Notice>
    </>
  );
}
