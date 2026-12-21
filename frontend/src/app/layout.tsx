import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: {
    default: 'Appinventiv · MSP AI WORKSPACE — Multi-Agent Software Delivery',
    template: '%s | MSP AI WORKSPACE',
  },
  description:
    'Multi-agent software delivery platform for GitHub, GitLab, and Jira — automating specs, code, tests, and review into develop.',
  applicationName: 'Appinventiv MSP AI WORKSPACE',
  authors: [{ name: 'Appinventiv' }],
  creator: 'Appinventiv',
  publisher: 'Appinventiv',
  icons: {
    icon: '/brand/appinventiv-icon.png',
    shortcut: '/brand/appinventiv-icon.png',
    apple: '/brand/appinventiv-icon.png',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0092FF',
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
