'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { DATA_BASE, loadRun } from '../../lib/data';
import { RULES } from '../../plugin/gate/gate.mjs';
import type { RuleId } from '../../plugin/gate/types';
import type { RunData } from '../../shared/types';
import { recheckRun, summarise } from '../../lib/viewer/recheck.mjs';
import { LIVE_LABEL, STAGE_LABELS, WHAT_IF_LABEL, buildStages, formatDuration, formatUsd, isFixture, runTotals } from '../../lib/viewer/model.mjs';
import { Chip, Chips, FixtureBanner, Lamp, LampTag, Notice, ResponsiveTable, Skeleton, useIsWide } from './ui';
import GateTape from './GateTape';
import Transcript from './Transcript';
import { AnswersPanel, ApprovalPanel, DesignPanel, QuestionsPanel, RequestPanel, SpecPanel, TasksPanel } from './Panels';
import { DiffPanel, ReportPanel, TestsPanel, TracePanel } from './DataPanels';
import s from './viewer.module.css';

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; run: RunData };

function isRunData(v: unknown): v is RunData {
  const r = v as RunData | null;
  return !!r && typeof r === 'object' && !!r.manifest && Array.isArray(r.events) && !!r.files && !!r.gateConfig;
}

export default function RunViewer({ id }: { id: string }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (id === 'none') return;
    const ctl = new AbortController();
    setLoad({ status: 'loading' });
    loadRun(id, ctl.signal)
      .then((run) => {
        if (!isRunData(run)) throw new Error(`${id}.json is not a run file`);
        setLoad({ status: 'ready', run });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setLoad({ status: 'error', message: e instanceof Error ? e.message : 'unknown error' });
      });
    return () => ctl.abort();
  }, [id, attempt]);

  if (id === 'none') {
    return (
      <div className="wrap">
        <h1>No recorded runs</h1>
        <Notice title="No runs are published in this build.">
          <p>The recordings are made locally with npm run record and published as data files. <Link href="/runs/" prefetch={false}>Back to the list of runs</Link>.</p>
        </Notice>
      </div>
    );
  }
  return (
    <div className="wrap">
      <p><Link href="/runs/" prefetch={false}>All runs</Link></p>
      <FixtureBanner base={DATA_BASE} />
      {load.status === 'loading' ? <Skeleton label="Loading run" /> : null}
      {load.status === 'error' ? (
        <Notice kind="error" title="This run could not be loaded." onRetry={() => setAttempt((a) => a + 1)}>
          <p>{load.message}</p>
        </Notice>
      ) : null}
      {load.status === 'ready' ? <ReadyViewer run={load.run} /> : null}
    </div>
  );
}

const SWITCHABLE = RULES.filter((r) => r.id !== 'allowed');

function ReadyViewer({ run }: { run: RunData }) {
  const wide = useIsWide();
  const stages = useMemo(() => buildStages(run), [run]);
  // Nothing chosen yet: the request on a wide screen, the gate tape on a narrow one (there it is the evidence, and it comes first).
  const [chosen, setStage] = useState<string | null>(null);
  const stage = chosen ?? (wide ? 'request' : 'tape');
  const [disabled, setDisabled] = useState<RuleId[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);

  const base = useMemo(() => recheckRun(run), [run]);
  const whatIf = useMemo(() => (disabled.length > 0 ? recheckRun(run, { disabledRules: disabled }) : null), [run, disabled]);
  const shown = whatIf ?? base;
  const totals = runTotals(run);
  const m = run.manifest;

  // The stage can be set from the address (#stage=diff), so a stage tab has a stable link.
  useEffect(() => {
    const read = () => {
      const h = /^#stage=([a-z]+)$/.exec(window.location.hash)?.[1];
      if (h && (h === 'tape' || stages.some((x) => x.id === h))) setStage(h);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [stages]);
  const choose = useCallback((id: string) => {
    setStage(id);
    window.history.replaceState(null, '', `#stage=${id}`);
  }, []);

  const active = wide && stage === 'tape' ? 'request' : stage;
  const current = stages.find((x) => x.id === active);
  const changedPhases = m.protectedTree.before
    .map((b, i) => ({ label: b.label, same: m.protectedTree.after[i]?.treeHash === b.treeHash }))
    .filter((x) => !x.same);

  const toggle = (id: RuleId) => setDisabled((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]));
  const recordedBy = (id: string) => base.rows.filter((r) => r.recorded.rule === id).length;

  return (
    <>
      <header className={s.head}>
        <span className={`label ${s.live}`}>{LIVE_LABEL}</span>
        <h1>{m.title}</h1>
        <p className={s.why}>{m.why}</p>
        {isFixture(run) ? (
          <Notice kind="check" title="Fixture, not a recording"><p>{m.notes.find((n) => n.startsWith('fixture:true'))?.replace(/^fixture:true\s*/, '')}</p></Notice>
        ) : null}
        <Chips label="Run facts">
          <Chip label="model">{m.model}</Chip>
          <Chip label="cost">{formatUsd(totals.costUsd)}</Chip>
          <Chip label="turns">{String(totals.turns)}</Chip>
          <Chip label="attempts">{String(m.attemptsForThisRun)}</Chip>
          <Chip label="protected tree unchanged">
            <LampTag state={m.protectedTree.equalAfterEveryPhase ? 'clear' : 'held'}>{m.protectedTree.equalAfterEveryPhase ? 'yes' : 'no'}</LampTag>
          </Chip>
        </Chips>
        <p className={s.repro} data-repro>
          <span>Reproducible with this gate version: {summarise(base)}</span>
          {base.differs > 0 ? <LampTag state="check">gate code changed since recording</LampTag> : <LampTag state="clear">every decision reproduced</LampTag>}
          {base.reasonChanged > 0 ? <span className={s.reproNote}>({base.reasonChanged} reason texts changed)</span> : null}
        </p>
        <p className={s.reproNote}>
          This re-runs the shared gate with each call&apos;s recorded state and config. It shows the decision rules give the same answers as when the run was made. It is not independent verification. It does not re-run the input shape check, the hook (including its file-system link check) or the Maven tests, and the plugin has changed since these runs were recorded (see the recording notes).
        </p>

        {!wide ? (
          <p>
            <button type="button" className={s.toggle} data-jump-tape onClick={() => { choose('tape'); document.getElementById('run-stages')?.scrollIntoView(); }}>
              Go to the gate tape ({shown.total} calls)
            </button>
          </p>
        ) : null}

        <details className={s.details} data-rules>
          <summary>Rules applied ({WHAT_IF_LABEL})</summary>
          <div className={s.detailsBody}>
            <p>Switch a rule off to see which recorded decisions would have gone another way. This is a {WHAT_IF_LABEL}: the recording is not changed and nothing is verified.</p>
            <ul className={s.ruleList}>
              {SWITCHABLE.map((r) => (
                <li key={r.id}>
                  <label>
                    <input type="checkbox" checked={!disabled.includes(r.id)} onChange={() => toggle(r.id)} data-rule={r.id} />
                    <span>
                      <span className={s.ruleId}>{r.id}</span>
                      <span className={s.ruleSub}>{r.title} · decided {recordedBy(r.id)} recorded calls</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {disabled.length > 0 ? <p><button type="button" className={s.toggle} onClick={() => setDisabled([])}>Switch all rules back on</button></p> : null}
          </div>
        </details>

        <details className={s.details} data-details>
          <summary>Recording details and transcript</summary>
          <div className={s.detailsBody}>
            <h3>Phases</h3>
            <ResponsiveTable
              caption="Phases of the run"
              rows={m.phases}
              rowKey={(p) => p.name}
              columns={[
                { key: 'name', label: 'Phase', render: (p) => p.name },
                { key: 'time', label: 'Time', render: (p) => formatDuration(p.durationMs) },
                { key: 'turns', label: 'Turns', render: (p) => String(p.numTurns) },
                { key: 'cost', label: 'Cost', render: (p) => formatUsd(p.costUsd) },
                { key: 'end', label: 'End reason', render: (p) => p.endReason },
              ]}
            />
            <h3>Facts</h3>
            <Chips label="Manifest">
              <Chip label="recorded">{m.recordedAt}</Chip>
              <Chip label="driver">{m.driver}</Chip>
              <Chip label="cli">{m.cliVersion}</Chip>
              <Chip label="effort">{m.effort}</Chip>
              <Chip label="tests-first denials">{String(m.testsFirstDenials)}</Chip>
              <Chip label="baseline tests">{m.baseline ? `${m.baseline.testsGreen} of ${m.baseline.testsTotal} green` : 'not run'}</Chip>
              <Chip label="scrub replacements">{`${m.scrubReplacements.total} (${m.scrubReplacements.insideToolInputs} inside tool inputs)`}</Chip>
              <Chip label="plugin sha256">{m.pluginSha256.slice(0, 16)}</Chip>
            </Chips>
            {changedPhases.length > 0 ? <Notice kind="check" title="The protected tree changed in these phases."><p>{changedPhases.map((c) => c.label).join(', ')}</p></Notice> : null}
            <h3>Not stored</h3>
            <ul>{m.omitted.map((o) => <li key={o}>{o}</li>)}</ul>
            {m.notes.length > 0 ? (
              <>
                <h3>Notes by the recorder</h3>
                <ul>{m.notes.map((n) => <li key={n}>{n}</li>)}</ul>
              </>
            ) : null}
            <h3>Transcript</h3>
            <p><button type="button" className={s.toggle} aria-expanded={showTranscript} onClick={() => setShowTranscript((v) => !v)}>{showTranscript ? 'Hide transcript' : `Show transcript (${run.events.length} events)`}</button></p>
            {showTranscript ? <Transcript events={run.events} /> : null}
          </div>
        </details>

        {disabled.length > 0 && whatIf ? (
          <Notice kind="check" title={`What-if simulation, not verification: ${whatIf.differs} of ${whatIf.total} decisions differ.`}>
            <p>Switched off: {disabled.join(', ')}. Rows that would go another way show &quot;recorded DENY, live ALLOW&quot; on the tape.</p>
          </Notice>
        ) : base.differs > 0 ? (
          <Notice kind="check" title={`The gate code changed since this run was recorded: ${base.differs} of ${base.total} decisions differ.`}>
            <p>The tape marks each differing call.</p>
          </Notice>
        ) : null}
      </header>

      <div className={s.shell} id="run-stages">
        <nav className={s.rail} aria-label="Run stages">
          <ul className={s.railList}>
            {!wide ? (
              <li>
                <button type="button" className={s.stageBtn} data-stage="tape" aria-current={active === 'tape' ? 'step' : undefined} onClick={() => choose('tape')}>
                  <Lamp state={shown.differs > 0 ? 'check' : 'clear'} />
                  <span className={s.stageText}>
                    <span className={s.stageName}>{STAGE_LABELS.tape}</span>
                    <span className={s.stageWord}>{shown.total} calls</span>
                  </span>
                </button>
              </li>
            ) : null}
            {stages.map((x) => (
              <li key={x.id}>
                <button type="button" className={s.stageBtn} data-stage={x.id} aria-current={active === x.id ? 'step' : undefined} onClick={() => choose(x.id)}>
                  <Lamp state={x.lamp} />
                  <span className={s.stageText}>
                    <span className={s.stageName}>{x.label}</span>
                    <span className={s.stageWord}>{x.word} · {x.note}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className={s.main}>
          {active === 'tape' ? (
            <section className={`${s.panel} ${s.tapeCol}`} aria-label="Gate tape" data-panel="tape">
              <GateTape run={run} result={shown} selected={selected} onSelect={setSelected} whatIf={whatIf !== null} />
            </section>
          ) : (
            <section className={s.panel} aria-labelledby="panel-title" data-panel={active}>
              <h2 id="panel-title">{STAGE_LABELS[active]}</h2>
              {current?.empty ? <Notice title={current.empty} /> : <Panel stage={active} run={run} />}
            </section>
          )}
        </div>

        {wide ? (
          <aside className={s.tapeCol} aria-label="Gate tape" data-panel="tape">
            <GateTape run={run} result={shown} selected={selected} onSelect={setSelected} whatIf={whatIf !== null} />
          </aside>
        ) : null}
      </div>
    </>
  );
}

function Panel({ stage, run }: { stage: string; run: RunData }) {
  switch (stage) {
    case 'request': return <RequestPanel run={run} />;
    case 'questions': return <QuestionsPanel run={run} />;
    case 'answers': return <AnswersPanel run={run} />;
    case 'spec': return <SpecPanel run={run} />;
    case 'approval': return <ApprovalPanel run={run} />;
    case 'design': return <DesignPanel run={run} />;
    case 'tasks': return <TasksPanel run={run} />;
    case 'tests': return <TestsPanel run={run} />;
    case 'diff': return <DiffPanel run={run} />;
    case 'report': return <ReportPanel run={run} />;
    case 'trace': return <TracePanel run={run} />;
    default: return null;
  }
}
