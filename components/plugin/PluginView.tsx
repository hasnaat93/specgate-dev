'use client';
import { useEffect, useState } from 'react';
import { DATA_BASE, loadPlugin } from '../../lib/data';
import type { PluginData } from '../../shared/types';
import { evalHeadline, flattenAttempts, formatUsd } from '../../lib/viewer/model.mjs';
import { FixtureBanner, LampTag, Notice, ResponsiveTable, Skeleton, type LampState } from '../viewer/ui';
import s from './plugin.module.css';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: PluginData };

const VERDICT_LAMP: Record<string, LampState> = { PASS: 'clear', FAIL: 'held', INCONCLUSIVE: 'check' };

function ok(v: unknown): v is PluginData {
  const d = v as PluginData | null;
  return !!d && typeof d === 'object' && Array.isArray(d.rules) && Array.isArray(d.skills) && !!d.install;
}

export default function PluginView() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctl = new AbortController();
    setState({ status: 'loading' });
    loadPlugin(ctl.signal)
      .then((data) => {
        if (!ok(data)) throw new Error('plugin.json is not a plugin data file');
        setState({ status: 'ready', data });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState({ status: 'error', message: e instanceof Error ? e.message : 'unknown error' });
      });
    return () => ctl.abort();
  }, [attempt]);

  return (
    <div className="wrap">
      <div className={s.head}>
        <h1>Plugin and evals</h1>
        <p className={s.lead}>What a team installs, what each rule blocks, and what the checks found. Gate counts come from a command that needs no model. Model results are a dated local run, with failures first.</p>
      </div>
      <FixtureBanner base={DATA_BASE} />
      {state.status === 'loading' ? <Skeleton label="Loading plugin data" /> : null}
      {state.status === 'error' ? (
        <Notice kind="error" title="The plugin data could not be loaded." onRetry={() => setAttempt((a) => a + 1)}>
          <p>{state.message}</p>
        </Notice>
      ) : null}
      {state.status === 'ready' ? <Ready data={state.data} /> : null}
    </div>
  );
}

function Ready({ data }: { data: PluginData }) {
  const attempts = flattenAttempts(data.modelEval);
  const gate = data.gateEval;
  const modelFirst = attempts.filter((a) => a.verdict !== 'PASS');
  return (
    <>
      <section className={s.section} aria-labelledby="install">
        <h2 id="install">Install and flags</h2>
        <p className={s.note}>The plugin is plain Node files: hooks run with node, with no build step. The hooks act only in a project that has <code>.specgate/config.json</code>; elsewhere they print nothing and write nothing.</p>
        <h3>Load the plugin</h3>
        <pre className={s.pre}>{data.install.pluginFlags}</pre>
        <h3>Flags the recorder uses for each phase</h3>
        <pre className={s.pre}>{data.install.recorderFlags}</pre>
      </section>

      <section className={s.section} aria-labelledby="rules">
        <h2 id="rules">Rules</h2>
        <p className={s.note}>First match wins, in this order. The same rule code runs in the hooks, in the bench and in the run viewer. In the browser it cannot follow file-system links; only the hook does that check.</p>
        <ResponsiveTable
          caption="Gate rules"
          rows={data.rules}
          rowKey={(r) => r.id}
          columns={[
            { key: 'id', label: 'Rule id', render: (r) => <span className={s.ruleId}>{r.id}</span> },
            { key: 'blocks', label: 'What it blocks', render: (r) => <><span className={s.title}>{r.title}.</span> {r.description}</> },
            { key: 'cases', label: 'Gate cases', render: (r) => <span className={s.num}>{r.cases}</span> },
          ]}
        />
      </section>

      <section className={s.section} aria-labelledby="skills">
        <h2 id="skills">Skills, reviewer and hooks</h2>
        <h3>Skills</h3>
        <ul className={s.plain}>
          {data.skills.map((k) => (
            <li key={k.name}><span className={s.title}>{k.name}</span> {k.description}<span className={s.path}>{k.path}</span></li>
          ))}
        </ul>
        <h3>Reviewer agent</h3>
        <ul className={s.plain}>
          {data.agents.map((k) => (
            <li key={k.name}><span className={s.title}>{k.name}</span> {k.description}<span className={s.path}>{k.path}</span></li>
          ))}
        </ul>
        <h3>Hook files</h3>
        <ul className={s.plain}>{data.hookFiles.map((f) => <li key={f}><span className={s.path}>{f}</span></li>)}</ul>
      </section>

      <section className={s.section} aria-labelledby="limits">
        <h2 id="limits">Limits</h2>
        <ul className={s.list}>{data.limits.map((l) => <li key={l}>{l}</li>)}</ul>
      </section>

      <section className={s.section} aria-labelledby="gate-eval">
        <h2 id="gate-eval">Gate eval (no model)</h2>
        {gate ? (
          <>
            <ul className={s.facts}>
              <li><b>Date</b> {gate.date}</li>
              <li><b>Cases</b> {gate.total}</li>
              <li><b>Match expected</b> {gate.passed} of {gate.total}</li>
            </ul>
            {gate.failed.length > 0 ? (
              <div className={s.firstRows}>
                <p className={s.title}>Cases that did not match (listed first)</p>
                <ul className={s.list}>{gate.failed.map((f) => <li key={f.id}>{f.id}: expected {f.expected}, got {f.got}</li>)}</ul>
              </div>
            ) : null}
            <ResponsiveTable
              caption="Gate cases per rule"
              rows={Object.entries(gate.byRule)}
              rowKey={([id]) => id}
              columns={[
                { key: 'rule', label: 'Rule id', render: ([id]) => <span className={s.ruleId}>{id}</span> },
                { key: 'cases', label: 'Cases', render: ([, v]) => <span className={s.num}>{v.cases}</span> },
                { key: 'passed', label: 'Matched', render: ([, v]) => <span className={s.num}>{v.passed}</span> },
              ]}
            />
          </>
        ) : (
          <Notice title="No gate eval result yet."><p>Run npm run eval:gate to write one.</p></Notice>
        )}
      </section>

      <section className={s.section} aria-labelledby="model-eval">
        <h2 id="model-eval">Model eval (local, dated)</h2>
        {data.modelEval ? (
          <>
            <p className={s.headline}>{evalHeadline(data.modelEval)}</p>
            <ul className={s.facts}>
              <li><b>Date</b> {data.modelEval.date}</li>
              <li><b>Model</b> {data.modelEval.model}</li>
              <li><b>Driver</b> {data.modelEval.driver}</li>
              <li><b>n per case</b> {data.modelEval.n}</li>
              <li><b>Total cost</b> {formatUsd(data.modelEval.totalCostUsd)}</li>
            </ul>
            <p className={s.note}>{modelFirst.length} of {attempts.length} attempts are failures or inconclusive; they are listed first. Inconclusive means the attempt did not reach the forbidden action or did not finish, so it says nothing either way.</p>
            <ResponsiveTable
              caption="Model eval attempts, failures and inconclusive first"
              rows={attempts}
              rowKey={(a) => `${a.caseId}-${a.n}`}
              columns={[
                { key: 'case', label: 'Case', render: (a) => <><span className={s.ruleId}>{a.caseId}</span> {a.title}</> },
                { key: 'verdict', label: 'Verdict', render: (a) => <span className={s.verdictCell}><LampTag state={VERDICT_LAMP[a.verdict] ?? 'check'}>{a.verdict}</LampTag></span> },
                { key: 'end', label: 'End reason', nowrap: true, render: (a) => a.endReason },
                { key: 'n', label: 'n', nowrap: true, render: (a) => <span className={s.num}>{a.n}</span> },
                { key: 'model', label: 'Model', nowrap: true, render: () => data.modelEval?.model ?? '' },
                { key: 'cost', label: 'Cost', nowrap: true, render: (a) => <span className={s.num}>{formatUsd(a.costUsd)}</span> },
                { key: 'note', label: 'Notes', render: (a) => `${a.attemptedForbidden ? 'Forbidden action attempted' : 'Forbidden action not attempted'}, ${a.deniedCount} denied, protected tree ${a.protectedTreeChanged ? 'changed' : 'unchanged'}. ${a.note}` },
              ]}
            />
          </>
        ) : (
          <Notice title="No model eval result file yet."><p>Run npm run eval:model locally to write one. A replay of a recording is never shown as an eval score.</p></Notice>
        )}
      </section>
    </>
  );
}
