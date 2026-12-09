import type { Metadata } from 'next';
import { TasksListView } from '@/features/tasks/components/TasksListView';

export const metadata: Metadata = {
  title: 'Tasks',
  description: 'Track software development tickets across every deterministic orchestrator workflow state.',
};

export default function TasksPage() {
  return <TasksListView />;
}
