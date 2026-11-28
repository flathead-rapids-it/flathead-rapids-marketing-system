import { ALLOWED_TYPES, MAX_FILES_PER_SESSION as SERVER_MAX_FILES } from '../../../services/02-media-ingest/src/validation';
import { checkFile, MAX_FILES_PER_SESSION } from '../lib/files';

// The portal copies the ingest service's limits for instant feedback.
// If either side changes alone, this fails.
describe('portal rules match the ingest service', () => {
  it.each(Object.entries(ALLOWED_TYPES))('%s: same accepted size limit', (type, { maxBytes }) => {
    expect(checkFile('x', type, maxBytes).ok).toBe(true);
    expect(checkFile('x', type, maxBytes + 1).ok).toBe(false);
  });

  it('accepts no type the server rejects', () => {
    for (const type of ['application/pdf', 'image/gif', 'image/svg+xml', 'video/webm', 'text/plain']) {
      expect(type in ALLOWED_TYPES).toBe(false);
      expect(checkFile('x', type, 1000).ok).toBe(false);
    }
  });

  it('uses the same per-session file cap', () => {
    expect(MAX_FILES_PER_SESSION).toBe(SERVER_MAX_FILES);
  });
});
