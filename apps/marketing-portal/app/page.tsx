'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { HOME_HREF } from '../lib/nav';

// Static hosting has no server redirects. Today is the first screen, also after sign-in
// (sign-in comes back to "/"). /moderation/ and every other old link still open as before.
// When Microsoft has just sent the person back, the address holds the sign-in answer (#code=... or #error=...).
// Leaving at once would drop it before MSAL read it, so the sign-in would never finish. Wait until MSAL has cleared it
// (it does, after reading it), at most 10 s.
const hasSignInAnswer = () => /(^|[#&?])(code|error)=/.test(window.location.hash + window.location.search);

export default function Home() {
  const router = useRouter();
  useEffect(() => {
    if (!hasSignInAnswer()) {
      router.replace(HOME_HREF);
      return;
    }
    let tries = 0;
    const t = setInterval(() => {
      if (!hasSignInAnswer() || ++tries >= 50) {
        clearInterval(t);
        router.replace(HOME_HREF);
      }
    }, 200);
    return () => clearInterval(t);
  }, [router]);
  return null;
}
