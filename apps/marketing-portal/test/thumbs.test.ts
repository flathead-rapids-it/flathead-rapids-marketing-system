import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createLimiter, loadThumb, thumbSrc, cachedThumb, _resetThumbs } from '../lib/thumbs';
import LoadingImage from '../components/LoadingImage';
import Media from '../components/Media';

beforeEach(_resetThumbs);

describe('createLimiter', () => {
  it('never runs more than max jobs at once and finishes them all', async () => {
    const run = createLimiter(2);
    let now = 0;
    let peak = 0;
    const job = () =>
      run(async () => {
        now++;
        peak = Math.max(peak, now);
        await new Promise((r) => setTimeout(r, 5));
        now--;
        return 1;
      });
    const out = await Promise.all([job(), job(), job(), job(), job()]);
    expect(out).toHaveLength(5);
    expect(peak).toBe(2);
  });
});

describe('thumbSrc', () => {
  it('makes a data link from an image reply and refuses anything else', () => {
    expect(thumbSrc({ content_type: 'image/jpeg', data: 'QUJD' })).toBe('data:image/jpeg;base64,QUJD');
    expect(thumbSrc({ content_type: 'text/html', data: 'QUJD' })).toBeNull();
    expect(thumbSrc({ content_type: 'image/jpeg', data: '" onerror="x' })).toBeNull();
  });
});

describe('loadThumb', () => {
  it('fetches once for the same id, then serves it from memory', async () => {
    const f = jest.fn().mockResolvedValue({ content_type: 'image/jpeg', data: 'QUJD' });
    const [a, b] = await Promise.all([loadThumb(f, 'x'), loadThumb(f, 'x')]);
    expect(a).toBe(b);
    await loadThumb(f, 'x');
    expect(f).toHaveBeenCalledTimes(1);
    expect(cachedThumb('x')).toBe(a);
  });
  it('does not keep a failure, so Retry fetches again', async () => {
    const f = jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ content_type: 'image/jpeg', data: 'QUJD' });
    await expect(loadThumb(f, 'y')).rejects.toThrow('down');
    await expect(loadThumb(f, 'y')).resolves.toContain('data:image/jpeg');
  });
});

describe('<LoadingImage>', () => {
  it('shows a spinner in a sized box while the picture loads, and lazy loads by default', () => {
    const html = renderToStaticMarkup(createElement(LoadingImage, { src: 'https://s/x.jpg', alt: 'A', className: 'aspect-square w-full' }));
    expect(html).toContain('role="status"');
    expect(html).toContain('aspect-square w-full');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('opacity-0');
  });
  it('loads the open photo at once and shows the small copy under the spinner', () => {
    const html = renderToStaticMarkup(createElement(LoadingImage, { src: 'https://s/x.jpg', alt: 'A', eager: true, placeholder: 'data:image/jpeg;base64,QUJD' }));
    expect(html).toContain('loading="eager"');
    expect(html).toContain('blur-sm');
  });
});

describe('<Media> grid tile', () => {
  it('has a spinner while a library tile loads', () => {
    const html = renderToStaticMarkup(createElement(Media, { url: 'https://s/x.jpg', mime: 'image/jpeg', alt: 'A', thumb: true, className: 'aspect-square w-full' }));
    expect(html).toContain('role="status"');
  });
});
