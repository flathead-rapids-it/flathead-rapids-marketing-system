'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText } from '../lib/deeplink';

/** copy(text) -> state 'idle' | 'copied' | 'failed', back to 'idle' after 2 s. */
export function useCopied(): ['idle' | 'copied' | 'failed', (text: string) => Promise<void>] {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = useCallback(async (text: string) => {
    setState((await copyText(text)) ? 'copied' : 'failed');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2000);
  }, []);
  return [state, copy];
}
