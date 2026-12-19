import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import PageShell, { PAGE_SHELL, PAGE_SHELL_BASE } from '../components/PageShell';
import { PAGE } from '../components/measure/parts';

describe('PageShell', () => {
  it('is one full-width, shrinkable, wrapping column with no max width', () => {
    for (const c of ['w-full', 'min-w-0', 'grid-cols-[minmax(0,1fr)]', '[overflow-wrap:anywhere]', 'p-4']) {
      expect(PAGE_SHELL).toContain(c);
    }
    expect(PAGE_SHELL).not.toMatch(/max-w-|mx-auto/);
    expect(PAGE_SHELL.startsWith(PAGE_SHELL_BASE)).toBe(true);
  });
  it('renders a main with the shell classes and merges extra ones', () => {
    const html = renderToStaticMarkup(createElement(PageShell, { className: 'extra', 'aria-busy': true }, 'hi'));
    expect(html).toMatch(/^<main /);
    expect(html).toContain(PAGE_SHELL);
    expect(html).toContain('extra');
  });
  it('is the Measure page box too', () => {
    expect(PAGE).toBe(PAGE_SHELL);
  });
  it('has no max width on the objective detail and new-objective pages', () => {
    for (const f of ['ObjectiveDetail', 'NewObjective']) {
      expect(readFileSync(join(__dirname, '..', 'components', 'objective', `${f}.tsx`), 'utf8')).not.toMatch(/max-w-/);
    }
  });
  it('has no max width on the post screen', () => {
    const src = readFileSync(join(__dirname, '..', 'components', 'objective', 'ItemView.tsx'), 'utf8');
    expect(src).not.toMatch(/max-w-(3xl|2xl|5xl|4xl)/);
    expect(src).toMatch(/<article className="grid grid-cols-\[minmax\(0,1fr\)\] gap-4">/);
  });
  it('has no max width on any page root', () => {
    // Page roots are the <main> in app/**/page.tsx. Centered notice screens (Shell, SessionGate, error) and dialogs are not pages.
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        return statSync(p).isDirectory() ? walk(p) : f === 'page.tsx' ? [p] : [];
      });
    const pages = walk(join(__dirname, '..', 'app'));
    expect(pages.length).toBeGreaterThan(5);
    const bad = pages.filter((p) => /<main[^>]*max-w-/.test(readFileSync(p, 'utf8')));
    expect(bad).toEqual([]);
  });
  it('is used by every single-column page', () => {
    const files = ['ReelLibrary', 'ReelDetail', 'ReelBuilder', 'PostHistory', 'UploadSwitch', 'PageLoading'];
    for (const f of files) {
      const src = readFileSync(join(__dirname, '..', 'components', `${f}.tsx`), 'utf8');
      expect(src).toContain('PAGE_SHELL');
      expect(src).not.toMatch(/max-w-(3xl|2xl|5xl)/);
    }
  });
});
