import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: {
    default: 'MSP AI WORKSPACE — Multi-Agent Software Delivery',
    template: '%s | MSP AI WORKSPACE',
  },
  description:
    'From Development Ticket to Verified Code — Automatically. Five independent AI agents controlled by a deterministic orchestrator merging verified code into develop.',
  applicationName: 'MSP AI WORKSPACE',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#FAFAFA',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
