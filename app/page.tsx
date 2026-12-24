import ExperimentProbe from '../components/ExperimentProbe';

export default function Home() {
  return (
    <div className="wrap">
      <h1>specgate-dev</h1>
      <p>A Claude Code team that wants the agent held to a human-approved spec, with the rules enforced by hooks and not by prompts.</p>
      <ExperimentProbe />
    </div>
  );
}
