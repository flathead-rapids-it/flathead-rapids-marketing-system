import { existsSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { gzipSync } from 'zlib';

/**
 * Keeps the Objective screens light on first load.
 *
 * 1. Always runs: the static import graph from the Objectives screen and the Shell must not reach the
 *    heavy parts that are only needed after a tap (song picker, command palette, shortcuts sheet, the
 *    Reel plan engine). `import('...')` and next/dynamic do not count as static.
 * 2. Runs after a static build only: set BUNDLE_OUT=<path to out/> (the build must use NEXT_OUTPUT=export).
 *    Script bytes for /objectives/ (scripts the browser fetches; the old-browser nomodule file is left out)
 *    must stay under the ceiling. Before this work the same measure was 876 KB raw (307 KB gzip incl. nomodule).
 */
const ROOT = join(__dirname, '..');
const ENTRIES = ['components/objective/Objectives.tsx', 'components/Shell.tsx'];
const MUST_STAY_OUT = ['components/MusicPickerBody.tsx', 'components/CommandPalette.tsx', 'components/ShortcutsSheet.tsx', 'lib/music-filter.ts'];

function resolve(from: string, spec: string): string | null {
  const base = join(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(c) && /\.tsx?$/.test(c)) return c;
  }
  return null;
}

/** Files reachable through static `import ... from './x'` and `export ... from './x'` (type-only imports skipped). */
function staticGraph(entries: string[]): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const todo = entries.map((e) => join(ROOT, e));
  while (todo.length) {
    const f = todo.pop() as string;
    if (files.has(f)) continue;
    files.add(f);
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/^(?:import|export)\s(?!type\s)[^;]*?from\s+'([^']+)'/gm)) {
      if (m[1].startsWith('.')) {
        const r = resolve(f, m[1]);
        if (r) todo.push(r);
      } else packages.add(m[1]);
    }
  }
  return { files, packages };
}

describe('Objective first load, import graph', () => {
  const { files, packages } = staticGraph(ENTRIES);
  const rel = new Set([...files].map((f) => f.slice(ROOT.length + 1)));

  it.each(MUST_STAY_OUT)('%s is not imported statically', (p) => {
    expect(rel.has(p)).toBe(false);
  });

  it('the Reel plan engine is not pulled in statically', () => {
    expect(packages.has('@frys/reel-plan')).toBe(false);
  });

  it('the song picker and the command palette are loaded with next/dynamic', () => {
    expect(readFileSync(join(ROOT, 'components/MusicPicker.tsx'), 'utf8')).toContain("dynamic(() => import('./MusicPickerBody')");
    expect(readFileSync(join(ROOT, 'components/Shell.tsx'), 'utf8')).toContain("dynamic(() => import('./CommandPalette')");
  });
});

/** Raw JS ceiling for /objectives/ (new size 807 KB, about 1.5% headroom). */
const CEILING_RAW = 820_000;

const out = process.env.BUNDLE_OUT;
(out ? describe : describe.skip)('Objective first load, built bytes (BUNDLE_OUT)', () => {
  it('stays under the ceiling', () => {
    const html = readFileSync(join(out as string, 'objectives/index.html'), 'utf8');
    const tags = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/noModule/i.test(t));
    const srcs = [...new Set(tags.map((t) => /\ssrc="\/?([^"]+\.js)"/.exec(t)?.[1]).filter((s): s is string => !!s))];
    let raw = 0;
    let gz = 0;
    for (const s of srcs) {
      const b = readFileSync(join(out as string, s));
      raw += b.length;
      gz += gzipSync(b).length;
    }
    console.log(`objectives first load: ${raw} raw, ${gz} gzip, ${srcs.length} files`);
    expect(raw).toBeLessThanOrEqual(CEILING_RAW);
  });
});
