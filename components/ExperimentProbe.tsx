'use client';
// Slice 0 probe: proves a client component can import the pure gate from a folder outside app/.
// The home-page worker replaces this file.
import { useState } from 'react';
import { RULES } from '../plugin/gate/rules.mjs';
import { evaluateToolCall } from '../plugin/gate/gate.mjs';

export default function ExperimentProbe() {
  const [out, setOut] = useState('');
  return (
    <div>
      <p>{RULES.length} rules loaded from plugin/gate/rules.mjs.</p>
      <button type="button" onClick={() => {
        try {
          const r = evaluateToolCall({} as never, { features: [], testsByAc: {} }, 'Bash', { command: 'pwd' });
          setOut(`${r.decision} ${r.rule}`);
        } catch (e) { setOut(String(e)); }
      }}>Run gate</button>
      <output>{out}</output>
    </div>
  );
}
