import { notFound } from 'next/navigation';
import AuthProvider from '../../components/AuthProvider';
import DebugPanel from '../../components/DebugPanel';

// Setup check for developers. This file is page.dev.tsx, so next.config.mjs only treats it
// as a page in `next dev`. It is not part of any production or exported build.

export default function DebugPage() {
  if (process.env.NODE_ENV === 'production') notFound();

  return (
    <AuthProvider>
      <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-6 px-4 py-6 md:py-12">
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold">Sign-in setup check</h1>
          <p className="text-neutral-600 dark:text-neutral-400">
            Developer page. Sign in, and this checks your Entra setup against what our servers require.
          </p>
        </header>
        <DebugPanel />
      </main>
    </AuthProvider>
  );
}
