// Points fontconfig at the fonts shipped with the service. Import this FIRST (before sharp): sharp's libvips reads fontconfig once, when it loads,
// so setting FONTCONFIG_FILE later changes nothing and text falls back to a system font (or boxes on Lambda, which has none).
// Lambda's zip is read-only, so the fontconfig cache goes under /tmp.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Folder with fonts/, stamps/ and frames/. In the Lambda zip it sits beside dist/; in the source tree beside src/. */
export const assetsDir = (): string => join(__dirname, '..', 'assets');

export function ensureFonts(): void {
  if (process.env.FONTCONFIG_FILE) return;
  const dir = join(tmpdir(), 'reel-fontconfig');
  mkdirSync(join(dir, 'cache'), { recursive: true });
  const conf = join(dir, 'fonts.conf');
  writeFileSync(conf, `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig><dir>${join(assetsDir(), 'fonts')}</dir><cachedir>${join(dir, 'cache')}</cachedir></fontconfig>\n`);
  process.env.FONTCONFIG_FILE = conf;
}

ensureFonts();
