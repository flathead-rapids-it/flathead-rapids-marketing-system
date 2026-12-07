import type { Metadata, Viewport } from 'next';
import AuthProvider from '../components/AuthProvider';
import './globals.css';

export const metadata: Metadata = {
  title: 'Marketing | Flathead Rapids Youth Soccer',
  description: 'Review uploads and browse the media library.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Lets the page use the notch area; the bars pad themselves with env(safe-area-inset-*).
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh antialiased">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
