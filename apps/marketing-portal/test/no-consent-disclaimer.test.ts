import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

// The owner does not want consent disclaimers in the picker, face, Library or Reel flows.
// The consent CARD on a photo (real data from the consent service) is a feature and is not covered here.
const BANNED = [/consent is not checked/i, /a person must check every photo/i, /i checked these/i, /before the reel is made/i, /consent_checked/];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    if (['node_modules', '.next', 'out', 'test'].includes(f)) return [];
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|md)$/.test(f) ? [p] : [];
  });
}

describe('no consent disclaimers in the portal or the picker route', () => {
  const root = join(__dirname, '..');
  const list = [...files(join(root, 'components')), ...files(join(root, 'lib')), ...files(join(root, 'app')), join(root, '../../services/06-asset-studio/src/routes/picker.ts'), join(root, '../../services/06-asset-studio/openapi/openapi.yaml')];
  it('finds the files to check', () => expect(list.length).toBeGreaterThan(20));
  it.each(BANNED.map((b) => [String(b), b] as const))('has no text matching %s', (_n, re) => {
    const hits = list.filter((f) => re.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
  it('the Use button says plain words', () => {
    expect(readFileSync(join(root, 'components/ReelSuggest.tsx'), 'utf8')).toContain('`Use ${shown.length} photos`');
  });
});
