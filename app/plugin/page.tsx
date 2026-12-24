import type { Metadata } from 'next';
import PluginView from '../../components/plugin/PluginView';

export const metadata: Metadata = {
  title: 'Plugin and evals',
  description: 'What the specgate plugin installs, what each gate rule blocks, the limits, and the dated eval results with failures first.',
};

export default function Page() {
  return <PluginView />;
}
