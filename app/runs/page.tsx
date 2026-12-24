import type { Metadata } from 'next';
import RunsList from '../../components/viewer/RunsList';

export const metadata: Metadata = {
  title: 'Recorded runs',
  description: 'Recorded Claude Code runs under the specgate gate, with every tool call, the spec, the diff, the test report and the trace matrix.',
};

export default function Page() {
  return <RunsList />;
}
