import type { Metadata } from 'next';
import { DashboardView } from '@/features/dashboard/components/DashboardView';

export const metadata: Metadata = {
  title: 'Overview',
  description: 'Workspace overview, active tickets, onboarding checklist, and multi-agent pipeline status.',
};

export default function DashboardPage() {
  return <DashboardView />;
}
