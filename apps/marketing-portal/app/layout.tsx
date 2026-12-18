import type { Metadata, Viewport } from 'next';
import AuthProvider from '../components/AuthProvider';
import NetworkBanner from '../components/NetworkBanner';
import SessionGate from '../components/SessionGate';
import ToastHost from '../components/Toast';
import MaintenanceGate from '@frys/web-auth/maintenance';
import './globals.css';

export const metadata: Metadata = {
  title: 'Marketing | Flathead Rapids Youth Soccer',
  description: 'Review uploads and browse the media library.',
  robots: { index: false, follow: false },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [{ url: '/favicon.ico' }, { url: '/icon-192.png', sizes: '192x192', type: 'image/png' }],
    apple: '/apple-touch-icon.png',
  },
  appleWebApp: { capable: true, title: 'FR Marketing', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Lets the page use the notch area; the bars pad themselves with env(safe-area-inset-*).
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0a6cbc' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0a0a' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        <AuthProvider>
          <SessionGate>
            <MaintenanceGate>{children}</MaintenanceGate>
          </SessionGate>
        </AuthProvider>
        {/* Outside <main> and the auth gate: messages and the offline banner must show on every screen. */}
        <NetworkBanner />
        <ToastHost />
      </body>
    </html>
  );
}
