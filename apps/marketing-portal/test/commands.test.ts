import { GO_KEYS, GO_TIMEOUT_MS, buildCommands, goStep, idTargets, isPaletteKey, isSheetKey, matchCommands } from '../lib/commands';
import { actionFor } from '../lib/review';
import { navFor } from '../lib/nav';
import { shortcutFor } from '../lib/shortcuts';

const manager = navFor(['marketing_manager']);
const admin = navFor(['marketing_manager', 'admin']);
const labels = (n: ReturnType<typeof buildCommands>) => n.map((c) => c.label);

describe('matchCommands', () => {
  it('ranks "lib" to Library first', () => {
    expect(matchCommands(buildCommands(manager), 'lib')[0].label).toBe('Go to Library');
  });
  it('shows all pages for an empty query', () => {
    const all = buildCommands(manager);
    expect(matchCommands(all, '')).toEqual(all);
    expect(labels(all)).toEqual(expect.arrayContaining(manager.map((n) => `Go to ${n.label}`)));
  });
  it('hides admin-only pages from non-admins', () => {
    expect(labels(buildCommands(manager))).not.toContain('Go to Settings');
    expect(labels(buildCommands(admin))).toContain('Go to Settings');
  });
  it('says nothing for text that matches nothing', () => {
    expect(matchCommands(buildCommands(manager), 'zzzqq')).toEqual([]);
  });
});

describe('idTargets', () => {
  const id = '0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b';
  it('offers one link per type, using each page\'s own param', () => {
    const t = idTargets(id, manager);
    expect(t.find((x) => x.href.startsWith('/library/'))?.href).toBe(`/library/?asset=${id}`);
    expect(t.find((x) => x.href.startsWith('/moderation/'))?.href).toBe(`/moderation/?item=${id}`);
    expect(t.find((x) => x.href.startsWith('/posts/'))?.href).toBe(`/posts/?id=${id}`);
  });
  it('opens an Email, Template, Person, Team, Group and Opted-out ID on its own page, not the Overview', () => {
    const t = idTargets(id, manager).map((x) => x.href);
    expect(t).toEqual(expect.arrayContaining([
      `/mail/sends/view/?id=${id}`, `/mail/templates/design/?id=${id}`, `/people/view/?id=${id}`, `/people/teams/view/?id=${id}`, `/people/groups/?open=${id}`, `/mail/suppressions/view/?id=${id}`,
    ]));
    expect(t).not.toContain(`/mail/?id=${id}`);
  });
  it('hides the Email and People types from a menu that does not list them', () => {
    expect(idTargets(id, manager.filter((n) => n.href !== '/mail/' && n.href !== '/people/')).map((x) => x.href).filter((h) => /^\/(mail|people)\//.test(h))).toEqual([]);
  });
  it('gives nothing for text that is not an ID', () => {
    expect(idTargets('hello world', manager)).toEqual([]);
    expect(idTargets('a/../b', manager)).toEqual([]);
    expect(idTargets('', manager)).toEqual([]);
    expect(idTargets('ab', manager)).toEqual([]);
  });
});

describe('keys', () => {
  it('opens on Ctrl or Cmd + K only', () => {
    expect(isPaletteKey({ key: 'k', ctrlKey: true })).toBe(true);
    expect(isPaletteKey({ key: 'K', metaKey: true })).toBe(true);
    expect(isPaletteKey({ key: 'k' })).toBe(false);
  });
  it('leaves ? to Library, and never fires while typing', () => {
    expect(isSheetKey({ key: '?' }, '/posts/')).toBe(true);
    expect(isSheetKey({ key: '?' }, '/library/')).toBe(false);
    expect(isSheetKey({ key: '?', target: { tagName: 'INPUT' } }, '/posts/')).toBe(false);
  });
  it('g then a letter jumps, no command fires while typing', () => {
    const typing = { tagName: 'TEXTAREA' };
    const a = goStep({ pendingAt: null }, { key: 'g' }, 0, manager);
    expect(a.state.pendingAt).toBe(0);
    expect(goStep(a.state, { key: 'l' }, 500, manager).href).toBe('/library/');
    expect(goStep({ pendingAt: null }, { key: 'g', target: typing }, 0, manager).state.pendingAt).toBeNull();
    expect(goStep(a.state, { key: 'l', target: typing }, 500, manager).href).toBeNull();
  });
  it('a pending g times out and clears on any other key', () => {
    const a = goStep({ pendingAt: null }, { key: 'g' }, 0, manager).state;
    expect(goStep(a, { key: 'l' }, GO_TIMEOUT_MS + 1, manager).href).toBeNull();
    const b = goStep(a, { key: 'x' }, 100, manager);
    expect(b.state.pendingAt).toBeNull();
    expect(goStep(b.state, { key: 'l' }, 200, manager).href).toBeNull();
  });
  it('does not jump to a page the person cannot see', () => {
    const a = goStep({ pendingAt: null }, { key: 'g' }, 0, manager).state;
    expect(goStep(a, { key: GO_KEYS['/settings/'] }, 10, manager).href).toBeNull();
  });
  it('takes no key that Library or Moderation already use', () => {
    const k = (key: string) => ({ key });
    // "g" starts a sequence, so no page may use it alone.
    expect(shortcutFor(k('g'))).toBeNull();
    expect(actionFor(k('g'), false)).toBeNull();
    expect(shortcutFor({ key: 'k', ctrlKey: true })).toBeNull();
    expect(actionFor({ key: 'k', ctrlKey: true }, false)).toBeNull();
    // The go letters are the key after "g", which the palette swallows, so they may overlap; the first key may not.
    expect(Object.values(GO_KEYS)).not.toContain('g');
  });
});
