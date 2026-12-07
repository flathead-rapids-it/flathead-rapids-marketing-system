import { readFileSync } from 'fs';
import { join } from 'path';
import { ApiError } from '../lib/api';
import { barTone, failureReason } from '../lib/summary';

const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');

describe('failureReason', () => {
  it('turns the messages the portal raises into short reasons', () => {
    expect(failureReason(new ApiError('No connection. Check your signal and try again.', 0).message)).toBe('No signal');
    expect(failureReason('The upload timed out. Please try again.')).toBe('Too slow');
    expect(failureReason('The server took too long. Please try again.')).toBe('Too slow');
    expect(failureReason('The upload was interrupted. Please try again.')).toBe('Connection dropped');
    expect(failureReason('Something went wrong. Please try again.')).toBe('Server problem');
    expect(failureReason(undefined)).toBe('Server problem');
  });
});

describe('barTone', () => {
  it('is amber as soon as one file failed', () => {
    expect(barTone(0)).toBe('ok');
    expect(barTone(1)).toBe('warn');
  });
});

// No browser in this jest setup: source checks for phone behaviour that is easy to lose in a later edit.
describe('upload screen source', () => {
  const uploader = read('components', 'Uploader.tsx');
  const progress = read('components', 'OverallProgress.tsx');
  const page = read('app', 'page.tsx');

  it('has separate photo and video capture buttons and a library button', () => {
    expect(uploader).toContain('accept="image/*" capture');
    expect(uploader).toContain('accept="video/*" capture');
    expect(uploader).toContain('Choose from library');
    expect(uploader).not.toContain('accept="image/*,video/*"\n              capture');
  });

  it('shows the buttons disabled before verification and ignores drops until then', () => {
    expect(uploader).toContain('disabled={!p.enabled}');
    expect(uploader).toContain('if (enabled) add(e.dataTransfer.files)');
  });

  it('hides the intro and the details once files exist', () => {
    expect(uploader).toContain('{!started && intro}');
    expect(uploader).toContain('{!started && (\n      <details');
  });

  it('keeps the progress card from pinning on short screens, and shows the offline banner there', () => {
    expect(progress).toContain('[@media(max-height:480px)]:static');
    expect(progress).toContain('No signal.');
    expect(progress).toContain('useOnline');
  });

  it('uses readable grey in dark mode for small text', () => {
    expect(page).toContain('dark:text-neutral-400');
    expect(page).not.toMatch(/text-neutral-500/);
  });
});
