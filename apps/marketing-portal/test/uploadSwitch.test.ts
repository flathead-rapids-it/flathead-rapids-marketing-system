import { createApi } from '../lib/api';
import { OFF_WARNING, changedText, stateText } from '../lib/uploadSwitch';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const on = { required: true, source: 'setting', updated_at: '2026-12-07T10:00:00Z', updated_by_name: 'Ada' } as const;

describe('upload switch', () => {
  it('reads and changes the setting on the ingest service', async () => {
    const f = jest.fn().mockResolvedValue(ok(on));
    const api = createApi('https://a', async () => 't', f);
    await api.verificationSetting();
    await api.setVerificationSetting(false);
    expect(f.mock.calls[0][0]).toBe('https://a/ingest/v1/settings/verification');
    expect(f.mock.calls[1][1].method).toBe('PUT');
    expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ required: false });
  });

  it('says plainly what each state means', () => {
    expect(stateText(on)).toMatch(/^On/);
    expect(stateText({ ...on, required: false })).toMatch(/^Off/);
    expect(OFF_WARNING).toBe('Anyone can upload without proving an email');
  });

  it('shows who changed it, or that it was never changed', () => {
    expect(changedText(on, () => 'Dec 7')).toBe('Changed by Ada on Dec 7');
    expect(changedText({ ...on, source: 'default', updated_at: null, updated_by_name: null })).toMatch(/Not changed yet/);
  });
});
