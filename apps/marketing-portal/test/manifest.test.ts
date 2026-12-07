import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const pub = join(__dirname, '..', 'public');
const manifest = JSON.parse(readFileSync(join(pub, 'manifest.webmanifest'), 'utf8'));

describe('portal manifest', () => {
  it('is installable: name, standalone, start_url, 192 and 512 icons', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });
  it('every icon file exists and is a PNG of the stated size', () => {
    for (const i of manifest.icons as { src: string; sizes: string }[]) {
      const p = join(pub, i.src);
      expect(existsSync(p)).toBe(true);
      const b = readFileSync(p);
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      expect(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`).toBe(i.sizes);
    }
  });
  it('theme colour matches the brand colour in globals.css', () => {
    const css = readFileSync(join(__dirname, '..', 'app', 'globals.css'), 'utf8');
    expect(css).toContain(`--color-brand: ${manifest.theme_color}`);
  });
  it('apple touch icon and favicon exist', () => {
    expect(existsSync(join(pub, 'apple-touch-icon.png'))).toBe(true);
    expect(existsSync(join(pub, 'favicon.ico'))).toBe(true);
  });
});
