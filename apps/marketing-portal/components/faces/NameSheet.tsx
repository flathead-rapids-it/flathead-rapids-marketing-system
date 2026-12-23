'use client';

import { useState } from 'react';
import { BottomSheet } from '../BottomSheet';
import PersonPicker from '../people/PersonPicker';
import { Alert, BusyButton, msg, secondary } from '../ui';
import { ApiError } from '../../lib/api';
import { REFUSAL, displayName, type PersonName, type Suggestion, facesApi } from '../../lib/faces-api';
import { fullName, type Person } from '../../lib/people-api';

/**
 * "Name this group": pick a person (the suggestion first, then a search over People), confirm, attach.
 * Nothing is attached until the confirm button. The sheet is a bottom sheet on a phone.
 */
export default function NameSheet({ api, faceId, photos, suggestion, names, onPicked, onClose, onDone }: {
  api: ReturnType<typeof facesApi>;
  faceId: string;
  photos: number;
  suggestion: Suggestion | null;
  names: ReadonlyMap<string, PersonName>;
  onPicked: (p: PersonName) => void;
  onClose: () => void;
  onDone: (personName: string) => void;
}) {
  const [pick, setPick] = useState<{ id: string; name: string; suggestionId?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = (p: Person) => {
    onPicked({ id: p.id, first_name: p.first_name, last_name: p.last_name, status: p.status, merged_into_id: p.merged_into_id });
    setPick({ id: p.id, name: fullName(p) });
  };
  async function go() {
    if (!pick || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.attach(faceId, pick.id, pick.suggestionId);
      onDone(pick.name);
    } catch (e) {
      setError(e instanceof ApiError && e.code && REFUSAL[e.code] ? REFUSAL[e.code] : msg(e, 'Could not attach this person.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <BottomSheet label="Name this group" onClose={onClose}>
      <h2 className="text-lg font-semibold">Name this group</h2>
      {!pick ? (
        <>
          {suggestion && (
            <button
              type="button"
              onClick={() => setPick({ id: suggestion.person_id, name: displayName(suggestion.person_id, names), suggestionId: suggestion.id })}
              className="min-h-11 rounded-md border border-brand px-3 text-left font-medium"
            >
              Looks like {displayName(suggestion.person_id, names)} ({Math.round(suggestion.score)})
            </button>
          )}
          <PersonPicker label="Find a person (players, parents, coaches)" onPick={choose} />
          <button type="button" onClick={onClose} className={`${secondary} justify-self-start`}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <p>
            All {photos} photo{photos === 1 ? '' : 's'} in this group will be listed under <b>{pick.name}</b>.
          </p>
          {error && <Alert>{error}</Alert>}
          <div className="flex flex-wrap gap-2">
            <BusyButton busy={busy} busyLabel="Naming…" onClick={() => void go()}>
              Name them
            </BusyButton>
            <button type="button" disabled={busy} onClick={() => setPick(null)} className={secondary}>
              Pick someone else
            </button>
          </div>
        </>
      )}
    </BottomSheet>
  );
}
