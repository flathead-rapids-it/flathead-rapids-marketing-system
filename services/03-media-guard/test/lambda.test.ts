const rekSend = jest.fn();
jest.mock('@aws-sdk/client-rekognition', () => ({
  RekognitionClient: jest.fn(() => ({ send: rekSend })),
  DetectModerationLabelsCommand: jest.fn((i) => i),
}));
const mockQuery = jest.fn();
const mockCapture = jest.fn();
jest.mock('@frys/media-meta', () => ({ readCaptureTime: (...a: unknown[]) => mockCapture(...a) }));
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
});

it('saves the file details and announces an approval', async () => {
  rekSend.mockResolvedValue({ ModerationLabels: [] });
  await handler(event);
  expect(mockQuery.mock.calls[0][1]).toEqual(['f1', 'approved', 0, 0, 0, 'uploads/s1/f1/a.jpg', 'image/jpeg', 999, new Date('2026-09-12T20:30:00Z')]);
  expect(mockCapture).toHaveBeenCalledWith(expect.anything(), undefined, 'uploads/s1/f1/a.jpg', 'image/jpeg');
  expect(mockPublishApproved).toHaveBeenCalledWith(
    expect.objectContaining({ file_id: 'f1', storage_key: 'uploads/s1/f1/a.jpg', mime_type: 'image/jpeg', size_bytes: 999 })
  );
  expect(mockDiscard).not.toHaveBeenCalled();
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
  expect(mockPublishApproved).toHaveBeenCalled();
});
