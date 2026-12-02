import { hasUnsavedInput, shouldAutoRedirect } from '../lib/session';

describe('shouldAutoRedirect', () => {
  it('redirects the first time on a clean page', () => {
    expect(shouldAutoRedirect({ alreadyRedirected: false, unsavedInput: false })).toBe(true);
  });
  it('does not loop', () => {
    expect(shouldAutoRedirect({ alreadyRedirected: true, unsavedInput: false })).toBe(false);
  });
  it('keeps unsaved text', () => {
    expect(shouldAutoRedirect({ alreadyRedirected: false, unsavedInput: true })).toBe(false);
  });
});

describe('hasUnsavedInput', () => {
  it('sees typed text', () => {
    expect(hasUnsavedInput([{ value: 'hi', defaultValue: '' }])).toBe(true);
  });
  it('ignores untouched, hidden and checkbox fields', () => {
    expect(
      hasUnsavedInput([
        { value: '', defaultValue: '' },
        { value: 'x', type: 'hidden' },
        { value: 'on', type: 'checkbox' },
      ])
    ).toBe(false);
  });
});
