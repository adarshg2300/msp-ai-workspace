import type { Metadata } from 'next';
import { AgentsView } from '@/features/agents/components/AgentsView';

export const metadata: Metadata = {
  title: '5 Independent Agents',
  description: 'Inspect responsibilities, tool permissions, isolation boundaries, and JSON contracts for agents A1 through A5.',
};

export default function AgentsPage() {
  return <AgentsView />;
}
