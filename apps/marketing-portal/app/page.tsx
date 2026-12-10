'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { HOME_HREF } from '../lib/nav';

// Static hosting has no server redirects. Today is the first screen, also after sign-in
// (sign-in comes back to "/"). /moderation/ and every other old link still open as before.
export default function Home() {
  const router = useRouter();
  useEffect(() => router.replace(HOME_HREF), [router]);
  return null;
}
