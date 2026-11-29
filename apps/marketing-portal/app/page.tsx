'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Static hosting has no server redirects. Moderation is the first screen.
export default function Home() {
  const router = useRouter();
  useEffect(() => router.replace('/moderation/'), [router]);
  return null;
}
