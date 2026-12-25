// React glue for the bench. All decisions are made by lib/bench/logic.mjs (tested in node); this hook only holds state,
// runs the async hashing and keeps the last result next to the inputs it was made from.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { GateConfig, GateState } from '../../plugin/gate/types';
import type { HomeData } from '../../shared/types';
import {
  acIdsOf, applyPreset, approveBench, benchFromRecorded, benchReducer, buildGateState, emptyBench, evaluateBench, fieldErrors,
  loadFeature, loadedPresetId, webCryptoAvailable,
  type BenchState, type EvalResult, type Recorded,
} from './logic.mjs';
import { sha256Hex } from '../webhash';

export type Derived =
  | { status: 'loading' }
  | { status: 'ready'; state: GateState }
  | { status: 'error'; kind: 'too-large' | 'hash-unavailable' | 'error'; message: string };

export interface StoredResult { key: string; value: EvalResult; recorded: Recorded | null }
export interface ApproveMessage { key: string; kind: 'ok' | 'refused' | 'error'; lines: string[] }

export function useBench(config: GateConfig) {
  const [bench, dispatch] = useReducer(benchReducer, undefined, emptyBench);
  const [derived, setDerived] = useState<Derived>({ status: 'loading' });
  const [result, setResult] = useState<StoredResult | null>(null);
  const [approveMsg, setApproveMsg] = useState<ApproveMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadedPreset, setLoadedPreset] = useState<{ id: string; key: string } | null>(null);
  const [cryptoOk, setCryptoOk] = useState(true);
  const configRef = useRef(config);
  configRef.current = config;

  const benchKey = useMemo(() => JSON.stringify(bench), [bench]);
  const acIds = useMemo(() => acIdsOf(bench), [bench.acceptance, bench.snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = useMemo(() => fieldErrors(bench), [bench]);

  // Only the browser knows whether WebCrypto exists; decide after mount so server and client markup agree.
  useEffect(() => { setCryptoOk(webCryptoAvailable()); }, []);

  // State shown in the strip: derived from the editors, with real hashes.
  useEffect(() => {
    let cancelled = false;
    if (errors.length > 0) {
      setDerived({ status: 'error', kind: 'too-large', message: errors.map((e) => e.message).join(' ') });
      return;
    }
    buildGateState(bench, sha256Hex).then(
      (state) => { if (!cancelled) setDerived({ status: 'ready', state }); },
      (e: unknown) => {
        if (cancelled) return;
        const unavailable = e instanceof Error && e.name === 'WebCryptoUnavailableError';
        setDerived({ status: 'error', kind: unavailable ? 'hash-unavailable' : 'error', message: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => { cancelled = true; };
  }, [bench, errors]);

  const run = useCallback(async (target: BenchState) => {
    setBusy(true);
    try {
      const value = await evaluateBench(target, configRef.current, sha256Hex);
      setResult({ key: JSON.stringify(target), value, recorded: target.recorded });
    } finally {
      setBusy(false);
    }
  }, []);

  const evaluate = useCallback(() => run(bench), [run, bench]);

  const approve = useCallback(async () => {
    try {
      const r = await approveBench(bench, sha256Hex);
      if (r.ok) {
        const next = benchReducer(bench, { type: 'approval', approval: r.approval });
        dispatch({ type: 'approval', approval: r.approval });
        setApproveMsg({ key: JSON.stringify(next), kind: 'ok', lines: [`Approved by visitor (human). spec.md ${r.approval.specHash.slice(0, 8)}, acceptance.md ${r.approval.acHash.slice(0, 8)}.`] });
      } else {
        setApproveMsg({ key: benchKey, kind: 'refused', lines: r.reasons });
      }
    } catch (e) {
      setApproveMsg({ key: benchKey, kind: 'error', lines: [e instanceof Error ? e.message : String(e)] });
    }
  }, [bench, benchKey]);

  const preset = useCallback(async (id: string) => {
    try {
      const next = await applyPreset(id, bench, sha256Hex);
      dispatch({ type: 'replace', bench: next });
      setLoadedPreset({ id, key: JSON.stringify(next) });
      setApproveMsg(null);
      await run(next);
    } catch (e) {
      setApproveMsg({ key: benchKey, kind: 'error', lines: [e instanceof Error ? e.message : String(e)] });
    }
  }, [bench, benchKey, run]);

  const tryRecorded = useCallback(async (blocked: NonNullable<HomeData['blocked']>) => {
    const next = benchFromRecorded(blocked);
    dispatch({ type: 'replace', bench: next });
    setLoadedPreset(null);
    setApproveMsg(null);
    await run(next);
  }, [run]);

  const loadOverdue = useCallback((feature: NonNullable<HomeData['featureOverdue']>) => {
    dispatch({ type: 'replace', bench: loadFeature(bench, feature, 'feature-overdue') });
    setApproveMsg(null);
  }, [bench]);

  const reset = useCallback(() => {
    dispatch({ type: 'replace', bench: emptyBench() });
    setLoadedPreset(null);
    setResult(null);
    setApproveMsg(null);
  }, []);

  const shownApproveMsg = approveMsg && approveMsg.key === benchKey ? approveMsg : null;

  const presetId = loadedPresetId(bench, loadedPreset);

  return { bench, benchKey, presetId, dispatch, derived, result, approveMsg: shownApproveMsg, busy, cryptoOk, acIds, errors, evaluate, approve, preset, tryRecorded, loadOverdue, reset };
}
