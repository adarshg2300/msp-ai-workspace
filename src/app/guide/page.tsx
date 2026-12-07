import type { Metadata } from 'next';
import { SetupGuideView } from '@/features/guide/components/SetupGuideView';

export const metadata: Metadata = {
  title: 'Setup Guide',
  description: 'Step-by-step guide to connect Claude, GitHub 4 Bot Apps, and Jira Webhooks and onboard your real project.',
};

export default function SetupGuidePage() {
  return <SetupGuideView />;
}
