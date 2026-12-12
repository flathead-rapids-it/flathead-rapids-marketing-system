'use client';

import { useState } from 'react';
import { Alert, BusyButton, input } from '../ui';
import { useApi } from '../Shell';
import { NOTE_MAX, noteLeft, noteToSend } from '../../lib/thread';
import { objErrorText } from '../../lib/objectives';
import HistoryList from './HistoryList';
import { useRoles } from './useObjApi';

/** The history of one post, with a box to leave a note or a handoff for the next person. Managers and admins can write. */
export default function Thread({ id, itemId, refresh }: { id: string; itemId: string; refresh?: string }) {
  const api = useApi();
  const { canWrite } = useRoles();
  const [text, setText] = useState('');
  const [handoff, setHandoff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState(0);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const n = noteToSend(text, handoff);
    if (!n.ok) return setError(n.error);
    setBusy(true);
    setError(null);
    try {
      await api.request('POST', `/campaigns/v1/objectives/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}/comments`, { text: n.text });
      setText('');
      setHandoff(false);
      setPosted((p) => p + 1);
    } catch (err) {
      setError(objErrorText(err, 'Could not save the note. Your text is still here.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <HistoryList id={id} itemId={itemId} refresh={`${refresh ?? ''}-${posted}`} />
      {canWrite && (
        <form onSubmit={(e) => void send(e)} className="grid grid-cols-[minmax(0,1fr)] gap-2" aria-label="Leave a note">
          <label className="grid gap-1 text-sm">{handoff ? 'Note for the next person' : 'Add a note'}
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={NOTE_MAX} className={`${input} w-full py-2`} placeholder={handoff ? 'What is left to do?' : 'Say something about this post'} />
            <span className={`text-xs ${noteLeft(text, handoff) < 0 ? 'text-red-700' : 'text-neutral-500'}`}>{noteLeft(text, handoff)} characters left</span>
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={handoff} onChange={(e) => setHandoff(e.target.checked)} className="size-5" />Leave this for the next person</label>
          {error && <Alert>{error}</Alert>}
          <BusyButton type="submit" busy={busy} busyLabel="Saving…" disabled={!text.trim()} className="self-start">{handoff ? 'Leave the note' : 'Add note'}</BusyButton>
        </form>
      )}
    </div>
  );
}
