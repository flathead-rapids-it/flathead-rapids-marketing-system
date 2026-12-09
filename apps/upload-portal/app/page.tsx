import AuthProvider from '../components/AuthProvider';
import AccountBar from '../components/AccountBar';
import Uploader from '../components/Uploader';
import MaintenanceGate from '@frys/web-auth/maintenance';

export default function Home() {
  return (
    <AuthProvider>
      <MaintenanceGate>
      <main className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col gap-6 px-4 py-6 md:py-12">
        <Uploader
          intro={
            <header className="flex flex-col gap-2">
              <h1 className="text-2xl font-bold md:text-3xl">Share your photos and videos</h1>
              <p className="text-base text-neutral-600 dark:text-neutral-400">
                Got a great shot from a game or practice? Send it to Flathead Rapids Youth Soccer. No account needed. We ask for your name and a verified email so the team can credit you and reach you.
              </p>
            </header>
          }
        />

        <AccountBar />

        <footer className="mt-auto pt-6 text-xs text-neutral-600 dark:text-neutral-400">
          <p>
            By sending files you confirm you took them or have permission to share them. We screen uploads from the
            public, and our team decides what is shared.
          </p>
        </footer>
      </main>
      </MaintenanceGate>
    </AuthProvider>
  );
}
