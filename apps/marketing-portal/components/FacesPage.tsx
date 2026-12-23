'use client';

import { useCallback, useMemo } from 'react';
import { useApi } from './Shell';
import { PAGE_SHELL } from './PageShell';
import CopyLink from './CopyLink';
import PageLoading from './PageLoading';
import { useQueryParam } from './useQueryParam';
import ChangesTab from './faces/ChangesTab';
import FaceGroupView from './faces/FaceGroupView';
import NamedTab from './faces/NamedTab';
import ToNameTab from './faces/ToNameTab';
import { setParams } from '../lib/deeplink';
import { TABS, facesApi, parseTab } from '../lib/faces-api';

/**
 * /faces/ has three tabs (?tab=name|named|changes). /faces/?face=<id> shows one face group and all its photos.
 * Everything that can be shared is in the address: the tab, search, sort, page, the open face, the open person.
 */
export default function FacesPage() {
  const shared = useApi();
  const api = useMemo(() => facesApi(shared), [shared]);
  const [face, setFace, ready] = useQueryParam('face');
  const [tabQ] = useQueryParam('tab');
  const tab = parseTab(tabQ);
  const open = useCallback((id: string) => setFace(id, 'push'), [setFace]);
  const go = useCallback((id: string) => setFace(id, 'replace'), [setFace]);
  if (!ready) return <PageLoading message="Loading faces" />;
  if (face) return <FaceGroupView id={face} onBack={() => setFace(null, 'push')} onGo={go} />;

  return (
    <main className={PAGE_SHELL}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Faces</h1>
        <CopyLink params={{ tab: tab === 'name' ? null : tab }} />
      </div>
      <div role="tablist" aria-label="Faces" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setParams({ tab: t.id === 'name' ? null : t.id, person: null, page: null, sort: null, dir: null, hide: null, q: null }, 'push')}
            className={`min-h-11 rounded-full border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${tab === t.id ? 'border-brand bg-brand text-white' : 'border-neutral-300 dark:border-neutral-700'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'name' && <ToNameTab api={api} onOpen={open} />}
      {tab === 'named' && <NamedTab api={api} onOpen={open} />}
      {tab === 'changes' && <ChangesTab api={api} onOpen={open} />}
    </main>
  );
}
