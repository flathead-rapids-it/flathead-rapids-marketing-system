const send = jest.fn();
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send })),
  DeleteObjectCommand: jest.fn((input) => ({ kind: 'delete', input })),
}));
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: jest.fn(() => ({ send })),
  PutEventsCommand: jest.fn((input) => ({ kind: 'put', input })),
}));

process.env.AWS_S3_QUARANTINE_BUCKET = 'quarantine-bucket';
process.env.AWS_EVENTBRIDGE_BUS = 'bus';

import { buildApprovedEvent, publishApproved, discardFile } from '../src/publish';

const row = {
  file_id: 'f1',
  storage_key: 'uploads/s/f1/a.jpg',
  mime_type: 'image/jpeg',
  size_bytes: '2048', // Postgres returns BIGINT as a string
  score_explicit: '1.5',
  score_violence: null,
  score_hate: 0,
};

beforeEach(() => send.mockReset());

describe('buildApprovedEvent', () => {
  it('carries where the file is, its type, its size and the scores', () => {
    expect(buildApprovedEvent(row)).toEqual({
      source: 'frys.guard',
      'detail-type': 'media.guard.approved',
      detail: {
        file_id: 'f1',
        storage_key: 'uploads/s/f1/a.jpg',
        mime_type: 'image/jpeg',
        size_bytes: 2048,
        scores: { explicit: 1.5, violence: 0, hate_symbols: 0 },
      },
    });
  });

  it('adds the uploader only when the row has one', () => {
    const who = { uploader_name: 'Pat', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com' };
    expect(buildApprovedEvent({ ...row, ...who })!.detail).toMatchObject(who);
    expect(Object.keys(buildApprovedEvent({ ...row, uploader_name: null })!.detail).some((k) => k.startsWith('uploader_'))).toBe(false);
  });

  it('returns null for an older row that has no file details', () => {
    expect(buildApprovedEvent({ ...row, storage_key: null })).toBeNull();
  });
});

describe('publishApproved', () => {
  it('puts the event on the bus', async () => {
    expect(await publishApproved(row)).toBe(true);
    const entry = send.mock.calls[0][0].input.Entries[0];
    expect(entry.DetailType).toBe('media.guard.approved');
    expect(entry.EventBusName).toBe('bus');
    expect(JSON.parse(entry.Detail).storage_key).toBe('uploads/s/f1/a.jpg');
  });

  it('sends nothing when there are no file details', async () => {
    expect(await publishApproved({ ...row, mime_type: null })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('discardFile', () => {
  it('deletes from the quarantine bucket', async () => {
    await discardFile('uploads/s/f1/a.jpg');
    expect(send.mock.calls[0][0].input).toEqual({ Bucket: 'quarantine-bucket', Key: 'uploads/s/f1/a.jpg' });
  });

  it('does nothing without a key', async () => {
    await discardFile(null);
    expect(send).not.toHaveBeenCalled();
  });
});
