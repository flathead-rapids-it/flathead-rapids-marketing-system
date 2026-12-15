'use client';

// The body of a page for an OLD address that moved. Use it as <Shell><RouteStub spec={...} what="emails" /></Shell>.
// It sits inside Shell, so a signed-out person signs in first and is sent on after. location.replace keeps Back working.
// A link the spec cannot map stays here and says so. The visible link also covers a browser with no script.
import { useEffect, useState } from 'react';
import { stubTarget, type StubSpec } from '../../lib/mail-routes';

export default function RouteStub({ spec, what }: { spec: StubSpec; what: string }) {
  const [unmatched, setUnmatched] = useState(false);
  useEffect(() => {
    const r = stubTarget(window.location.search, spec);
    if (r.ok) window.location.replace(r.href);
    else setUnmatched(true);
    // The spec is a constant of the page file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <main className="grid w-full min-w-0 content-start gap-3 p-4">
      <h1 className="text-2xl font-semibold">{unmatched ? 'This link could not be matched' : 'This page moved'}</h1>
      <p role="status">{unmatched ? `This old link does not match a ${what} page.` : 'Taking you to the new page…'}</p>
      <a href={spec.to} className="inline-flex min-h-11 items-center justify-self-start rounded-lg bg-brand px-4 font-semibold text-white">Go to {what}</a>
    </main>
  );
}
