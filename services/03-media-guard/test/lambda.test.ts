const rekSend = jest.fn();
jest.mock('@aws-sdk/client-rekognition', () => ({
  RekognitionClient: jest.fn(() => ({ send: rekSend })),
  DetectModerationLabelsCommand: jest.fn((i) => i),
}));
const mockQuery = jest.fn();
const mockCapture = jest.fn();
const mockSha = jest.fn();
jest.mock('@frys/media-meta', () => ({ readCaptureTime: (...a: unknown[]) => mockCapture(...a), sha256OfObject: (...a: unknown[]) => mockSha(...a) }));
jest.mock('@aws-sdk/client-s3', () => ({ S3Client: jest.fn(() => ({})) }));
jest.mock('@frys/db', () => ({ createDb: () => ({ query: (...a: unknown[]) => mockQuery(...a) }) }));
const mockPublishApproved = jest.fn();
const mockPutEvent = jest.fn();
const mockDiscard = jest.fn();
jest.mock('../src/publish', () => ({
  publishApproved: (...a: unknown[]) => mockPublishApproved(...a),
  putEvent: (...a: unknown[]) => mockPutEvent(...a),
  discardFile: (...a: unknown[]) => mockDiscard(...a),
}));

import { handler } from '../src/lambda';

const event = {
  source: 'frys.ingest',
  'detail-type': 'media.uploaded.anonymous',
  detail: { file_id: 'f1', session_id: 's1', storage_key: 'uploads/s1/f1/a.jpg', mime_type: 'image/jpeg', size_bytes: 999 },
};

beforeEach(() => {
  jest.resetAllMocks();
  mockQuery.mockResolvedValue({ rows: [{ id: 'm1' }] });
  mockCapture.mockResolvedValue(new Date('2026-09-12T20:30:00Z'));
  mockSha.mockResolvedValue('d'.repeat(64));
});

it('sends a clean photo to manual review, never straight to the library', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  await handler(event);
  expect(mockQuery.mock.calls[0][1]).toEqual(['f1', 'manual_review', 0, 0, 0, 'uploads/s1/f1/a.jpg', 'image/jpeg', 999, new Date('2026-09-12T20:30:00Z'), null, null, null, null, 'd'.repeat(64)]);
  expect(mockCapture).toHaveBeenCalledWith(expect.anything(), undefined, 'uploads/s1/f1/a.jpg', 'image/jpeg');
  expect(mockPutEvent).toHaveBeenCalledWith('frys.guard', 'media.guard.manual_review', expect.objectContaining({ file_id: 'f1' }));
  expect(mockPublishApproved).not.toHaveBeenCalled();
  expect(mockDiscard).not.toHaveBeenCalled();
});

it('keeps who sent the file in the moderation row', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  const who = { uploader_name: 'Pat Smith', uploader_contact_kind: 'email', uploader_contact: 'pat@example.com' };
  await handler({ ...event, detail: { ...event.detail, ...who } });
  expect((mockQuery.mock.calls[0][1] as unknown[]).slice(-4, -1)).toEqual(['Pat Smith', 'email', 'pat@example.com']);
  expect(mockPublishApproved).not.toHaveBeenCalled();
});

it('uses the hash ingest sent and does not read the file again', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  await handler({ ...event, detail: { ...event.detail, content_sha256: 'e'.repeat(64) } });
  expect((mockQuery.mock.calls[0][1] as unknown[]).slice(-1)).toEqual(['e'.repeat(64)]);
  expect(mockSha).not.toHaveBeenCalled();
});

it('hashes an auto-rejected file too, before it is deleted, so the picture cannot come back', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [{ Name: 'Explicit Nudity', Confidence: 97 }] });
  await handler(event);
  expect((mockQuery.mock.calls[0][1] as unknown[]).slice(-1)).toEqual(['d'.repeat(64)]);
  expect(mockDiscard).toHaveBeenCalled();
});

it('screens the file even when hashing fails', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  mockSha.mockRejectedValue(new Error('S3 down'));
  await handler(event);
  expect((mockQuery.mock.calls[0][1] as unknown[]).slice(-1)).toEqual([null]);
});

it('deletes the file when it is rejected', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [{ Name: 'Explicit Nudity', Confidence: 97 }] });
  await handler(event);
  expect(mockPutEvent).toHaveBeenCalledWith('frys.guard', 'media.guard.rejected', expect.objectContaining({ file_id: 'f1' }));
  expect(mockDiscard).toHaveBeenCalledWith('uploads/s1/f1/a.jpg');
  expect(mockPublishApproved).not.toHaveBeenCalled();
});

it('keeps the file and asks for a human when unsure', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [{ Name: 'Violence', Confidence: 60 }] });
  await handler(event);
  expect(mockPutEvent).toHaveBeenCalledWith('frys.guard', 'media.guard.manual_review', expect.anything());
  expect(mockDiscard).not.toHaveBeenCalled();
});

it('does nothing twice for the same file', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  mockQuery.mockResolvedValue({ rows: [] });
  await handler(event);
  expect(mockPublishApproved).not.toHaveBeenCalled();
});

it('still screens a file whose time cannot be read', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  mockCapture.mockResolvedValue(null);
  await handler(event);
  expect((mockQuery.mock.calls[0][1] as unknown[])[8]).toBeNull();
  expect(mockQuery.mock.calls[0][1]).toEqual(expect.arrayContaining(['manual_review']));
});

describe('files Rekognition cannot screen', () => {
  const big = (over: Record<string, unknown>) => ({ ...event, detail: { ...event.detail, ...over } });

  it.each([
    ['HEIC', { mime_type: 'image/heic' }],
    ['HEIF', { mime_type: 'image/heif' }],
    ['WebP', { mime_type: 'image/webp' }],
    ['video', { mime_type: 'video/quicktime' }],
    ['a JPEG over 15 MB', { size_bytes: 15 * 1024 * 1024 + 1 }],
  ])('sends %s to manual review without calling Rekognition', async (_n, over) => {
    await handler(big(over));
    expect(rekSend).not.toHaveBeenCalled();
    const params = mockQuery.mock.calls[0][1] as unknown[];
    expect(params.slice(0, 5)).toEqual(['f1', 'manual_review', null, null, null]);
    expect(params[9]).toMatch(/^unsupported_for_auto_screen/);
    expect(mockPutEvent).toHaveBeenCalledWith('frys.guard', 'media.guard.manual_review', expect.objectContaining({ file_id: 'f1' }));
    expect(mockPublishApproved).not.toHaveBeenCalled();
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  it('still screens a PNG and a JPEG of exactly 15 MB', async () => {
    rekSend.mockResolvedValue({ ModerationLabels: [] });
    await handler(big({ mime_type: 'image/png', size_bytes: 15 * 1024 * 1024 }));
    expect(rekSend).toHaveBeenCalledTimes(1);
    expect((mockQuery.mock.calls[0][1] as unknown[]).slice(0, 5)).toEqual(['f1', 'manual_review', 0, 0, 0]);
  });

  it('is quiet when the same file comes twice', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    await handler(big({ mime_type: 'image/heic' }));
    expect(mockPutEvent).not.toHaveBeenCalled();
  });
});
