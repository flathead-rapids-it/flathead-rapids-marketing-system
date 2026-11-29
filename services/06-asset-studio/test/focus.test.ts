import { detectFocus, toPixels } from '../src/focus';

const rek = (impl: (name: string) => any) => ({ send: async (cmd: any) => impl(cmd.constructor.name) }) as any;
const bb = (Left: number, Top: number, Width: number, Height: number) => ({ Left, Top, Width, Height });

describe('detectFocus', () => {
  it('uses the box around all faces', async () => {
    const r = rek(() => ({ FaceDetails: [{ BoundingBox: bb(0.1, 0.1, 0.1, 0.1) }, { BoundingBox: bb(0.6, 0.2, 0.1, 0.1) }] }));
    const f = await detectFocus(r, Buffer.alloc(1), 1000, 1000);
    expect(f?.found).toBe('faces');
    expect(f?.box).toEqual({ x: 100, y: 100, w: 600, h: 200 });
  });

  it('falls back to people and balls when there are no faces', async () => {
    const r = rek((n) =>
      n === 'DetectFacesCommand'
        ? { FaceDetails: [] }
        : { Labels: [{ Name: 'Soccer Ball', Instances: [{ BoundingBox: bb(0.5, 0.5, 0.1, 0.1) }] }, { Name: 'Grass', Instances: [{ BoundingBox: bb(0, 0, 1, 1) }] }] }
    );
    const f = await detectFocus(r, Buffer.alloc(1), 1000, 500);
    expect(f).toEqual({ found: 'labels', box: { x: 500, y: 250, w: 100, h: 50 } });
  });

  it('returns null when nothing is found', async () => {
    expect(await detectFocus(rek(() => ({})), Buffer.alloc(1), 100, 100)).toBeNull();
  });

  it('returns null, not an error, when Rekognition fails', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const r = { send: async () => { throw new Error('denied'); } } as any;
    expect(await detectFocus(r, Buffer.alloc(1), 100, 100)).toBeNull();
    spy.mockRestore();
  });

  it('keeps boxes inside the image', () => {
    expect(toPixels(bb(-0.1, 0.9, 0.5, 0.5), 100, 100)).toEqual({ x: 0, y: 90, w: 50, h: 10 });
  });
});
