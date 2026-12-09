import type { Metadata } from 'next';
import { WorkflowView } from '@/features/workflow/components/WorkflowView';

export const metadata: Metadata = {
  title: 'Live Pipeline',
  description: 'Step-by-step five-agent delivery pipeline with independent sandbox execution, human gates, and failure recovery loops.',
};

export default function WorkflowPage() {
  return <WorkflowView />;
}
