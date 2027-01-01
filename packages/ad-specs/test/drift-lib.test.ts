import { extract, limitsOnly, stable } from './drift-lib';

describe('drift-lib normalisation (offline)', () => {
  test('footer copyright year does not change the text', () => {
    expect(stable('Video max 4GB ©2026 Google')).toBe(stable('Video max 4GB ©2027 Google'));
    expect(stable('Video max 4GB © 2026 Meta')).toBe(stable('Video max 4GB © 2027 Meta'));
  });

  test('a changed limit still changes the text', () => {
    expect(stable('Video max 4GB ©2027 Google')).not.toBe(stable('Video max 8GB ©2027 Google'));
  });

  test('docs.x.com keeps only limit tokens; prose and dates are ignored', () => {
    const a = '<p>Videos may be 512 MB and 20 min. Updated 2026-12-07T07:52:35.423Z</p>';
    const b = '<p>New intro sentence. Videos may be 512 MB and 20 min. Updated 2027-01-02T01:00:00.000Z</p>';
    const url = 'https://docs.x.com/x-ads-api/creatives';
    expect(extract(url, a)).toBe(extract(url, b));
    expect(extract(url, a)).not.toBe(extract(url, a.replace('512', '256')));
  });

  test('other hosts keep the full text', () => {
    const u = 'https://www.facebook.com/x';
    expect(extract(u, '<p>alpha beta</p>')).not.toBe(extract(u, '<p>alpha gamma</p>'));
  });

  test('limitsOnly drops long ids', () => {
    expect(limitsOnly('id 1029825579531807971 limit 512')).toBe('512');
  });
});
