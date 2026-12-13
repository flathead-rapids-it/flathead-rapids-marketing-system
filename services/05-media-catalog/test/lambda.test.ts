const s3Send = jest.fn();
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: s3Send })),
  CopyObjectCommand: jest.fn((input) => ({ kind: 'copy', input })),
  DeleteObjectCommand: jest.fn((input) => ({ kind: 'delete', input })),
}));
const rekSend = jest.fn();
jest.mock('@aws-sdk/client-rekognition', () => ({
  RekognitionClient: jest.fn(() => ({ send: rekSend })),
  DetectLabelsCommand: jest.fn((input) => ({ kind: 'labels', input })),
  DetectFacesCommand: jest.fn((input) => ({ kind: 'faces', input })),
}));
const ebSend = jest.fn();
jest.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: jest.fn(() => ({ send: ebSend })),
  PutEventsCommand: jest.fn((input) => ({ kind: 'put', input })),
}));
const mockQuery = jest.fn();
const mockCapture = jest.fn();
const mockSha = jest.fn();
jest.mock('@frys/media-meta', () => ({ readCaptureTime: (...a: unknown[]) => mockCapture(...a), sha256OfObject: (...a: unknown[]) => mockSha(...a) }));
jest.mock('@frys/db', () => ({ createDb: () => ({ query: (...a: unknown[]) => mockQuery(...a) }) }));

process.env.AWS_S3_ASSETS_BUCKET = 'library';
process.env.AWS_S3_STAGING_BUCKET = 'staging';
process.env.AWS_S3_QUARANTINE_BUCKET = 'quarantine';
process.env.AWS_EVENTBRIDGE_BUS = 'bus';

import { handler, mediaTypeFor, isThrottle } from '../src/lambda';

const KEY = 'uploads/s1/f1/a.jpg';

beforeEach(() => {
  [s3Send, rekSend, ebSend, mockQuery].forEach((m) => m.mockReset());
  rekSend.mockResolvedValue({ Labels: [{ Name: 'Soccer' }] });
  mockQuery.mockResolvedValue({ rows: [{ id: 'asset1' }] });
  mockCapture.mockReset();
  mockSha.mockReset();
  mockSha.mockResolvedValue('b'.repeat(64));
  mockCapture.mockResolvedValue(new Date('2026-09-12T20:30:00Z'));
});

const s3Calls = () => s3Send.mock.calls.map((c) => c[0]);
const insertParams = () => mockQuery.mock.calls[0][1] as unknown[];

describe('guard approval (anonymous upload)', () => {
  const event = {
    source: 'frys.guard',
    'detail-type': 'media.guard.approved',
    detail: { file_id: 'f1', storage_key: KEY, mime_type: 'video/mp4', size_bytes: 5000, scores: {} },
  };

  it('copies from the quarantine bucket, then deletes the original', async () => {
    await handler(event);
    expect(s3Calls()).toEqual([
      { kind: 'copy', input: { Bucket: 'library', CopySource: `quarantine/${KEY}`, Key: `assets/${KEY}` } },
      { kind: 'delete', input: { Bucket: 'quarantine', Key: KEY } },
    ]);
  });

  it('stores the real type and size, not placeholders', async () => {
    await handler(event);
    const p = insertParams();
    expect(p[1]).toBe('video');
    expect(p[4]).toBe('video/mp4');
    expect(p[5]).toBe(5000);
  });

  it('reports the real media type in the catalog event', async () => {
    await handler(event);
    const detail = JSON.parse(ebSend.mock.calls[0][0].input.Entries[0].Detail);
    expect(detail.media_type).toBe('video');
  });

  it('stores club tags from labels and faces, not the raw labels', async () => {
    rekSend.mockImplementation(async (cmd: { kind: string }) =>
      cmd.kind === 'faces' ? { FaceDetails: [] } : { Labels: [{ Name: 'Soccer', Confidence: 99 }, { Name: 'Clothing', Confidence: 99 }] }
    );
    await handler(event);
    expect(rekSend.mock.calls.map((c) => c[0].kind)).toEqual(['labels', 'faces']);
    expect(JSON.parse(ebSend.mock.calls[0][0].input.Entries[0].Detail).tags).toEqual(['soccer']);
  });

  it('keeps the label tags when face details fail', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    rekSend.mockImplementation(async (cmd: { kind: string }) => {
      if (cmd.kind === 'faces') throw new Error('AccessDenied');
      return { Labels: [{ Name: 'Soccer', Confidence: 99 }] };
    });
    await handler(event);
    expect(JSON.parse(ebSend.mock.calls[0][0].input.Entries[0].Detail).tags).toEqual(['soccer']);
  });

  it('asks Rekognition to read the file from the library bucket', async () => {
    await handler(event);
    expect(rekSend.mock.calls[0][0].input.Image.S3Object).toEqual({ Bucket: 'library', Name: `assets/${KEY}` });
  });
});

describe('rating, name sort key and tag links', () => {
  const event = { source: 'frys.guard', 'detail-type': 'media.guard.approved', detail: { file_id: 'f1', storage_key: 'uploads/s1/f1/IMG_0042.JPG', mime_type: 'image/jpeg', size_bytes: 1, scores: {} } };

  it('new photos start at rating 0 with a lowercase, short name_sort', async () => {
    await handler(event);
    expect(String(mockQuery.mock.calls[0][0])).toContain('rating, name_sort');
    expect(insertParams().slice(-2, -1)).toEqual(['img_0042.jpg']);
    const long = { ...event, detail: { ...event.detail, storage_key: `uploads/s1/f1/${'A'.repeat(300)}.jpg` } };
    mockQuery.mockClear();
    await handler(long);
    expect((insertParams().slice(-2, -1)[0] as string).length).toBe(200);
  });

  it('stores the SHA-256: the one ingest sent, else read from the library bucket, else NULL', async () => {
    await handler(event);
    expect(insertParams().slice(-1)).toEqual(['b'.repeat(64)]);
    expect(mockSha).toHaveBeenCalledTimes(1);

    mockQuery.mockClear();
    mockSha.mockClear();
    await handler({ ...event, detail: { ...event.detail, content_sha256: 'c'.repeat(64) } });
    expect(insertParams().slice(-1)).toEqual(['c'.repeat(64)]);
    expect(mockSha).not.toHaveBeenCalled();

    mockQuery.mockClear();
    mockSha.mockRejectedValue(new Error('S3 down'));
    await handler(event);
    expect(insertParams().slice(-1)).toEqual([null]);
  });

  it('a failing tag-table write is logged and does not fail the upload or lose the event', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockQuery.mockImplementation(async (q: string) => {
      if (q.startsWith('INSERT INTO media_assets')) return { rows: [{ id: 'asset1' }] };
      if (q.includes('FROM tags') || q.includes('asset_tags') || q.startsWith('INSERT INTO tags')) throw new Error('relation "tags" does not exist');
      return { rows: [] };
    });
    await expect(handler(event)).resolves.toBeUndefined();
    expect(ebSend).toHaveBeenCalledTimes(1);
  });
});

describe('uploader', () => {
  const who = { uploader_name: 'Pat Smith', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com' };
  const sql = () => String(mockQuery.mock.calls[0][0]);

  it('stores who sent a file that came through the guard', async () => {
    await handler({ source: 'frys.guard', 'detail-type': 'media.guard.approved', detail: { file_id: 'f1', storage_key: KEY, mime_type: 'image/jpeg', size_bytes: 1, scores: {}, ...who } });
    expect(insertParams().slice(-5, -2)).toEqual(['Pat Smith', 'email', 'pat@example.com']);
    expect(sql()).toContain('uploader_contact');
  });

  it('stores staff identity from a signed-in upload', async () => {
    await handler({ source: 'frys.ingest', 'detail-type': 'media.uploaded.authenticated', detail: { file_id: 'f1', session_id: 's1', storage_key: KEY, user_id: 'u1', mime_type: 'image/jpeg', size_bytes: 1, ...who } });
    expect(insertParams().slice(-5, -2)).toEqual(['Pat Smith', 'email', 'pat@example.com']);
  });

  it('leaves it empty (not invented) when the event has none', async () => {
    await handler({ source: 'frys.guard', 'detail-type': 'media.guard.approved', detail: { file_id: 'f1', storage_key: KEY, mime_type: 'image/jpeg', size_bytes: 1, scores: {} } });
    expect(insertParams().slice(-5, -2)).toEqual([null, null, null]);
  });

  it('keeps the identity out of the event log and the catalog event', async () => {
    await handler({ source: 'frys.guard', 'detail-type': 'media.guard.approved', detail: { file_id: 'f1', storage_key: KEY, mime_type: 'image/jpeg', size_bytes: 1, scores: {}, ...who } });
    expect(JSON.stringify(ebSend.mock.calls)).not.toContain('pat@example.com');
    expect(JSON.stringify(mockQuery.mock.calls[1])).not.toContain('pat@example.com');
  });
});

describe('capture time', () => {
  it('reads it from the library copy and stores it', async () => {
    await handler({
      source: 'frys.guard',
      'detail-type': 'media.guard.approved',
      detail: { file_id: 'f1', storage_key: KEY, mime_type: 'image/jpeg', size_bytes: 5, scores: {} },
    });
    expect(mockCapture).toHaveBeenCalledWith(expect.anything(), 'library', `assets/${KEY}`, 'image/jpeg');
    expect(insertParams()[8]).toEqual(new Date('2026-09-12T20:30:00Z'));
  });
});

describe('signed-in upload', () => {
  it('copies from the staging bucket', async () => {
    await handler({
      source: 'frys.ingest',
      'detail-type': 'media.uploaded.authenticated',
      detail: { file_id: 'f2', session_id: 's', storage_key: KEY, user_id: 'u1', mime_type: 'image/png', size_bytes: 10 },
    });
    expect(s3Calls()[0].input.CopySource).toBe(`staging/${KEY}`);
    expect(insertParams()[1]).toBe('photo');
  });
});

describe('mediaTypeFor', () => {
  it.each([
    ['image/jpeg', 'photo'],
    ['video/quicktime', 'video'],
    ['application/pdf', 'document'],
  ])('%s -> %s', (mime, type) => expect(mediaTypeFor(mime)).toBe(type));
});

describe('Rekognition errors when tagging', () => {
  const event = {
    source: 'frys.guard',
    'detail-type': 'media.guard.approved',
    detail: { file_id: 'f1', storage_key: KEY, mime_type: 'image/jpeg', size_bytes: 5000, scores: {} },
  };
  const fail = (name: string) => rekSend.mockRejectedValue(Object.assign(new Error(name), { name }));

  it.each(['ThrottlingException', 'ProvisionedThroughputExceededException'])('rethrows %s so EventBridge retries', async (name) => {
    fail(name);
    await expect(handler(event)).rejects.toThrow(name);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(ebSend).not.toHaveBeenCalled();
  });

  it('still catalogs the file with no tags for other errors', async () => {
    fail('InvalidImageFormatException');
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await handler(event);
    expect(insertParams()[6]).toBe('[]');
    spy.mockRestore();
  });

  it('survives a retry when the file was already moved', async () => {
    s3Send.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'NoSuchKey' }));
    await handler(event);
    expect(rekSend.mock.calls[0][0].input.Image.S3Object.Name).toBe(`assets/${KEY}`);
    expect(mockQuery).toHaveBeenCalled();
  });

  it('knows throttle errors', () => {
    expect(isThrottle({ name: 'ThrottlingException' })).toBe(true);
    expect(isThrottle(new Error('x'))).toBe(false);
    expect(isThrottle(null)).toBe(false);
  });
});
