'use client';
// Tests, diff, test report and trace matrix panels. Recorded text is rendered as React text only.
import { useMemo, useState } from 'react';
import type { RunData } from '../../shared/types';
import type { TraceMatrix, TraceTest } from '../../plugin/gate/types';
import { TRACE_STATEMENT, diffOutsideAllowed, highlightTags, joinTestReports, splitDiff } from '../../lib/viewer/model.mjs';
import { Lamp, LampTag, Notice, ResponsiveTable, TABLE_MIN_WIDTH, useContainerWidth, type LampState } from './ui';
import s from './viewer.module.css';

export function TestsPanel({ run }: { run: RunData }) {
  const files = Object.entries(run.files.testSources ?? {});
  return (
    <>
      <p className={s.panelNote}>Test sources the agent added. Acceptance tags are highlighted.</p>
      {files.map(([path, src]) => (
        <details key={path} className={s.file} open={files.length === 1}>
          <summary><span className={s.stat}>{path}</span></summary>
          <div className={s.fileBody}>
            <pre className={s.pre}>
              {highlightTags(src).map((seg, i) => (seg.tag ? <mark key={i} className={s.mark}>{seg.text}</mark> : <span key={i}>{seg.text}</span>))}
            </pre>
          </div>
        </details>
      ))}
    </>
  );
}

const CAP = 300;

function FileDiff({ file, outside }: { file: ReturnType<typeof splitDiff>[number]; outside: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? file.lines : file.lines.slice(0, CAP);
  const cls = { add: s.dAdd, del: s.dDel, hunk: s.dHunk, meta: s.dMeta, ctx: '' } as const;
  return (
    <details className={s.file}>
      <summary>
        <span className={s.fileHead}>
          <span className={s.stat}>{file.path}</span>
          <span className={s.kind}>{file.status}</span>
          <span className={`${s.stat} ${s.statAdd}`}>+{file.added}</span>
          <span className={`${s.stat} ${s.statDel}`}>-{file.removed}</span>
          {outside ? <LampTag state="check">outside specs and src</LampTag> : null}
        </span>
      </summary>
      <div className={s.fileBody}>
        <pre className={s.pre}>
          {shown.map((l, i) => <span key={i} className={`${s.dl} ${cls[l.kind]}`}>{l.text === '' ? ' ' : l.text}</span>)}
        </pre>
        {file.lines.length > CAP && !all ? (
          <p className={s.more}><button type="button" className={s.toggle} onClick={() => setAll(true)}>Show all {file.lines.length} lines</button></p>
        ) : null}
      </div>
    </details>
  );
}

export function DiffPanel({ run }: { run: RunData }) {
  const files = useMemo(() => splitDiff(run.files.diff), [run]);
  const outside = useMemo(() => new Set(diffOutsideAllowed(files)), [files]);
  const summary = run.events.filter((e) => e.kind === 'summary');
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return (
    <>
      <p className={s.panelNote}>
        {files.length} files changed, +{added} -{removed}. The recorder computed this diff against the baseline commit; the agent had no way to run git diff.
      </p>
      {outside.size > 0 ? <Notice kind="check" title="Paths outside specs/, src/main and src/test changed."><p>{[...outside].join(', ')}</p></Notice> : null}
      {files.map((f) => <FileDiff key={f.path} file={f} outside={outside.has(f.path)} />)}
      {summary.length > 0 ? (
        <>
          <h3>Change summary written by the agent</h3>
          {summary.map((e) => <pre key={e.i} className={s.pre}>{e.text}</pre>)}
        </>
      ) : null}
    </>
  );
}

function StatusMark({ status }: { status: string }) {
  const lamp: LampState = status === 'passed' ? 'clear' : status === 'skipped' || status === 'not run' || status === 'not present' ? 'check' : 'held';
  return <span className={`${s.status}`}><Lamp state={lamp} size={14} />{status}</span>;
}

export function ReportPanel({ run }: { run: RunData }) {
  const base = run.files.surefireBaseline;
  const fin = run.files.surefireFinal;
  const rows = useMemo(() => joinTestReports(run), [run]);
  const totals = (r: typeof base) => (r ? `${r.totals.tests} tests, ${r.totals.failures} failed, ${r.totals.errors} errors, ${r.totals.skipped} skipped` : 'not run');
  return (
    <>
      <p className={s.panelNote}>The recorder ran Maven itself: once on a copy with the baseline src/main, once on the real workspace.</p>
      <div className={s.totals}>
        <div className={s.totalBox}><h4>Baseline source</h4><p>{totals(base)}</p>{base?.compileError ? <p>The tests did not compile against it. That counts as red.</p> : null}</div>
        <div className={s.totalBox}><h4>Final</h4><p>{totals(fin)}</p></div>
      </div>
      <ResponsiveTable
        caption="Test results, baseline against final"
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: 'test', label: 'Test', render: (r) => <span className={s.stat}>{r.class.split('.').pop()}#{r.method}</span> },
          { key: 'tags', label: 'Tags', render: (r) => (r.tags.length ? <span className={s.chipRow}>{r.tags.map((t) => <span key={t} className={`${s.tag} ${s.tagOn}`}>{t}</span>)}</span> : <span className={s.dim}>none</span>) },
          { key: 'base', label: 'Baseline', render: (r) => <StatusMark status={r.baseline} /> },
          { key: 'final', label: 'Final', render: (r) => <StatusMark status={r.final} /> },
        ]}
      />
    </>
  );
}

function TestLine({ t }: { t: TraceTest }) {
  const before = t.baselineLabel === 'compile-error' ? 'compile error before (counts as red)' : t.redBefore ? 'red before' : t.baselineLabel === 'green' ? 'NOT red before' : 'baseline not run';
  return (
    <li>
      <span className={s.stat}>{t.class.split('.').pop()}#{t.method}</span>
      <span className={`${s.flag} ${t.redBefore ? s.flagOk : s.flagWarn}`}>{before}</span>
      <span className={`${s.flag} ${t.greenAfter ? s.flagOk : s.flagBad}`}>{t.greenAfter ? 'green after' : 'NOT green after'}</span>
      {t.noAssertion ? <span className={`${s.flag} ${s.flagWarn}`}>no assertion token</span> : null}
    </li>
  );
}

function CodeFiles({ files }: { files: string[] }) {
  if (files.length === 0) return <span className={s.dim}>none found</span>;
  return <ul className={s.traceTest}>{files.map((f) => <li key={f}><span className={s.stat}>{f}</span></li>)}</ul>;
}

function RowBody({ row }: { row: TraceMatrix['rows'][number] }) {
  return (
    <>
      {row.acs.length === 0 ? <p className={s.dim}>No acceptance criterion covers this requirement.</p> : null}
      {row.acs.map((ac) => (
        <div key={ac.ac} className={s.traceAc}>
          <span className={s.id}>{ac.ac}</span>
          {ac.tests.length === 0 ? <span className={`${s.flag} ${s.flagBad}`}>no tagged test</span> : <ul className={s.traceTest}>{ac.tests.map((t) => <TestLine key={`${t.class}#${t.method}`} t={t} />)}</ul>}
        </div>
      ))}
    </>
  );
}

export function TracePanel({ run }: { run: RunData }) {
  const trace = run.files.trace;
  const [ref, roomy] = useContainerWidth<HTMLDivElement>(TABLE_MIN_WIDTH);
  if (!trace) return null;
  return (
    <div ref={ref}>
      <p className={s.statement}>The matrix {TRACE_STATEMENT}.</p>
      {trace.gaps.length > 0 ? (
        <Notice kind="check" title={`${trace.gaps.length} ${trace.gaps.length === 1 ? 'gap' : 'gaps'} found`}>
          <ul className={s.gaps}>{trace.gaps.map((g) => <li key={`${g.kind}${g.id}`}><b>{g.kind}</b>: {g.message}</li>)}</ul>
        </Notice>
      ) : null}
      {roomy ? (
        <ResponsiveTable
          caption="Requirements to acceptance criteria to tests"
          rows={trace.rows}
          rowKey={(r) => r.req}
          columns={[
            { key: 'req', label: 'Requirement', render: (r) => <><span className={s.id}>{r.req}</span> <span className={s.kind}>{r.kind}</span><div>{r.text}</div></> },
            { key: 'ac', label: 'Criteria and tests', render: (r) => <RowBody row={r} /> },
            { key: 'code', label: 'Code files (heuristic)', render: (r) => <CodeFiles files={r.codeFiles} /> },
          ]}
        />
      ) : (
        <div>
          {trace.rows.map((r) => (
            <article key={r.req} className={s.traceRow}>
              <h4><span className={s.id}>{r.req}</span> <span className={s.kind}>{r.kind}</span></h4>
              <p>{r.text}</p>
              <RowBody row={r} />
              <p className={s.heur}>Code files (heuristic, by name and content):</p>
              <CodeFiles files={r.codeFiles} />
            </article>
          ))}
        </div>
      )}
      <p className={s.heur}>The code link is a heuristic: it lists changed src/main files whose name or content mentions the feature. It is not a coverage measurement.</p>
    </div>
  );
}
