import { Readable } from 'node:stream';
import { sha256OfObject } from '../src/index';

const fakeS3 = (body: Buffer[] | null) => ({ send: async () => ({ Body: body ? Readable.from(body) : undefined }) }) as never;

describe('sha256OfObject', () => {
  it('hashes all the chunks of the object', async () => {
    // sha256("abc")
    const got = await sha256OfObject(fakeS3([Buffer.from('a'), Buffer.from('bc')]), 'b', 'k');
    expect(got).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('throws when S3 returns no body', async () => {
    await expect(sha256OfObject(fakeS3(null), 'b', 'k')).rejects.toThrow('Empty S3 body');
  });
});
