import type { Metadata } from 'next';
import { LoginView } from '@/features/auth/components/LoginView';

export const metadata: Metadata = {
  title: 'Sign In — Appinventiv',
  description: 'Sign in to Appinventiv MSP AI Workspace — Multi-Agent Software Delivery Platform.',
};

export default function LoginPage() {
  return <LoginView />;
}
