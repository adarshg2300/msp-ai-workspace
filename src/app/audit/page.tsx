import type { Metadata } from 'next';
import { AuditLogView } from '@/features/audit/components/AuditLogView';

export const metadata: Metadata = {
  title: 'Audit Log',
  description: 'Immutable, filterable audit trail of every workflow transition, contract artifact, and security decision.',
};

export default function AuditPage() {
  return <AuditLogView />;
}
