'use client';

import React from 'react';
import { usePathname } from 'next/navigation';
import { WorkspaceProvider } from '@/hooks/useWorkspace';
import { AppShell } from '@/components/layout/AppShell';

const STANDALONE_ROUTES = ['/login', '/api-docs'];

export function Providers({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isStandalone = STANDALONE_ROUTES.some(
    (route) => pathname === route || pathname?.startsWith(`${route}/`)
  );

  return (
    <WorkspaceProvider>
      {isStandalone ? children : <AppShell>{children}</AppShell>}
    </WorkspaceProvider>
  );
}
