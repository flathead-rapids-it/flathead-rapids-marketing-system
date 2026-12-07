import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const pub = join(__dirname, '..', 'public');
const PNG = Buffer.from([137, 80, 78, 71]);

describe('install files for the upload site', () => {
  const manifest = JSON.parse(readFileSync(join(pub, 'manifest.webmanifest'), 'utf8'));

  it('has the fields a phone needs to offer "Add to Home Screen"', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('lists 192 and 512 icons that exist and are PNG files', () => {
    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    for (const icon of manifest.icons as { src: string }[]) {
      const file = join(pub, icon.src);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file).subarray(0, 4).equals(PNG)).toBe(true);
    }
  });

  it('has the apple-touch icon and favicon the layout links to', () => {
    for (const f of ['apple-touch-icon.png', 'favicon.png']) {
      expect(readFileSync(join(pub, f)).subarray(0, 4).equals(PNG)).toBe(true);
    }
  });

  it('layout asks for edge-to-edge and theme colour', () => {
    const layout = readFileSync(join(__dirname, '..', 'app', 'layout.tsx'), 'utf8');
    expect(layout).toContain("viewportFit: 'cover'");
    expect(layout).toContain('themeColor');
    expect(layout).toContain('/manifest.webmanifest');
  });
});
