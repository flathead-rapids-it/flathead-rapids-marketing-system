'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { startRecording, recordPage } from '../lib/feedbackLog';
import { OPEN_FEEDBACK_EVENT } from '../lib/feedback';
import { URL_EVENT } from '../lib/deeplink';

// The box itself loads only when someone opens it. This part is small: it starts the page memory and waits for the open event.
const FeedbackDialog = dynamic(() => import('./FeedbackDialog'), { ssr: false });

/** Render once, inside the signed-in Shell. Nothing shows until a person opens it: no pop-up, no nag, no auto-open. */
export default function FeedbackHost({ path }: { path: string | null }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    startRecording();
    const on = () => setOpen(true);
    window.addEventListener(OPEN_FEEDBACK_EVENT, on);
    return () => window.removeEventListener(OPEN_FEEDBACK_EVENT, on);
  }, []);

  // One entry per page the person visits (path and query: this app keeps page state in the address).
  useEffect(() => {
    if (path) recordPage(`${window.location.pathname}${window.location.search}`);
  }, [path]);
  useEffect(() => {
    const here = () => recordPage(`${window.location.pathname}${window.location.search}`);
    window.addEventListener(URL_EVENT, here);
    window.addEventListener('popstate', here);
    return () => {
      window.removeEventListener(URL_EVENT, here);
      window.removeEventListener('popstate', here);
    };
  }, []);

  return open ? <FeedbackDialog onClose={() => setOpen(false)} /> : null;
}
