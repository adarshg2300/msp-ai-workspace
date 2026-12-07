import type { Metadata } from 'next';
import { TaskDetailView } from '@/features/tasks/components/TaskDetailView';

export function generateMetadata({ params }: { params: { id: string } }): Metadata {
  return {
    title: `Task ${params.id}`,
    description: `Complete specifications, diffs, test reports, code review findings, and audit history for ${params.id}.`,
  };
}

export default function TaskDetailPage() {
  return <TaskDetailView />;
}
