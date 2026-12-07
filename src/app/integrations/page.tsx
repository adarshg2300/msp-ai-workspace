import type { Metadata } from 'next';
import { IntegrationsView } from '@/features/integrations/components/IntegrationsView';

export const metadata: Metadata = {
  title: 'Webhooks & Integrations',
  description: 'Inspect Jira, GitHub, Slack, and CI webhook adapters and simulate HMAC-signed deliveries.',
};

export default function IntegrationsPage() {
  return <IntegrationsView />;
}
