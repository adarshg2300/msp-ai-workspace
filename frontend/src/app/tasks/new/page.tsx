import type { Metadata } from 'next';
import { NewTaskWizardView } from '@/features/tasks/components/NewTaskWizardView';

export const metadata: Metadata = {
  title: 'New Task',
  description: 'Create and validate a software development ticket to launch the five-agent pipeline.',
};

export default function NewTaskPage() {
  return <NewTaskWizardView />;
}
