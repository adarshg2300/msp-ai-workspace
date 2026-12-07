import type { Metadata } from 'next';
import { ApprovalsView } from '@/features/approvals/components/ApprovalsView';

export const metadata: Metadata = {
  title: 'Approvals',
  description: 'Human-in-the-loop approval queue for high-risk specifications, QA sign-offs, escalations, and master releases.',
};

export default function ApprovalsPage() {
  return <ApprovalsView />;
}
