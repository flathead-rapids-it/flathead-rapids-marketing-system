import { readFileSync } from 'fs';
import { join } from 'path';

// The jest setup here has no browser, so these checks read the form's source for the
// phone behaviour that is easy to lose in a later edit. Real keyboard and focus behaviour
// still needs a phone.
const src = readFileSync(join(__dirname, '..', 'components', 'IdentityGate.tsx'), 'utf8');

describe('identity gate form on phones', () => {
  it('moves focus to the code field when the code step opens', () => {
    expect(src).toContain('codeRef');
    expect(src).toMatch(/step === 'code'\)\s*codeRef\.current\?\.focus\(\)/);
  });

  it('puts the error next to the fields and links it to them', () => {
    expect(src).toContain("'aria-invalid': true");
    expect(src).toContain("'aria-describedby': 'gate-error'");
    expect(src).toContain('id="gate-error"');
    expect(src).toContain('scrollIntoView');
    // the old bottom-of-card alert is gone: exactly one alert element for the error
    expect(src.match(/id="gate-error"/g)).toHaveLength(1);
  });

  it('does not promise "optional" when the settings could not be loaded', () => {
    expect(src).toContain('optionsFailed');
    expect(src).toContain('Try again');
    expect(src).toContain('!required && !optionsFailed');
  });

  it('paints the form at once, fail closed, with a wait sign after 3 s', () => {
    expect(src).not.toContain('if (!loaded) return');
    expect(src).not.toContain('Loading…');
    expect(src).toContain('if (loaded) onChange(identity, !!identity || (!required && !optionsFailed))');
    expect(src).toContain("optionalNote ? 'Who is sending? (optional for now)' : 'Who is sending?'");
    expect(src).toContain('setTimeout(() => setSlow(true), 3000)');
    expect(src).toContain('min-h-[22rem]');
  });

  it('wraps the masked email instead of cutting it off', () => {
    expect(src).not.toContain('min-w-0 truncate');
    expect(src).toContain('[overflow-wrap:anywhere]');
  });

  it('sets the keyboard hints', () => {
    for (const a of ['autoCapitalize="words"', 'autoCapitalize="none"', 'spellCheck={false}', 'enterKeyHint="done"']) {
      expect(src).toContain(a);
    }
  });
});
