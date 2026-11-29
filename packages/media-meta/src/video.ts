// When a video was recorded, from the MP4 / MOV header ("mvhd" box).
// Phones write creation_time there, in seconds since 1904-01-01 UTC.
//
// The header ("moov") can sit at the start or the end of the file, so this walks
// the top-level boxes with small range reads instead of loading the whole video.

/** Reads bytes [start, end) of the file. */
export type ReadRange = (start: number, end: number) => Promise<Uint8Array>;

const MAC_EPOCH_TO_UNIX_S = 2082844800; // seconds from 1904-01-01 to 1970-01-01
const MAX_MOOV_BYTES = 8 * 1024 * 1024; // a moov box larger than this is not worth reading
const MAX_BOXES = 64;

const type = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u32 = (b: Uint8Array, at: number) => new DataView(b.buffer, b.byteOffset).getUint32(at);
const u64 = (b: Uint8Array, at: number) => Number(new DataView(b.buffer, b.byteOffset).getBigUint64(at));

/** Finds a box by type among the boxes in b[from, to). Returns where its body starts and ends. */
function findChild(b: Uint8Array, from: number, to: number, want: string): { body: number; end: number } | null {
  let at = from;
  while (at + 8 <= to) {
    let size = u32(b, at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) return null;
      size = u64(b, at + 8);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header) return null;
    if (type(b, at + 4) === want) return { body: at + header, end: Math.min(at + size, to) };
    at += size;
  }
  return null;
}

/** creation_time from an mvhd box body. 0 means "not set". */
export function mvhdCreationTime(b: Uint8Array, body: number, end: number): Date | null {
  if (body + 12 > end) return null;
  const version = b[body];
  const seconds = version === 1 ? (body + 12 <= end ? u64(b, body + 4) : 0) : u32(b, body + 4);
  if (!seconds) return null;
  return new Date((seconds - MAC_EPOCH_TO_UNIX_S) * 1000);
}

/** Reads the recording time from an MP4 / MOV file of the given size. Null when it has none. */
export async function videoCreationTime(read: ReadRange, fileSize: number): Promise<Date | null> {
  let at = 0;
  for (let i = 0; i < MAX_BOXES && at + 8 <= fileSize; i++) {
    const head = await read(at, Math.min(at + 16, fileSize));
    if (head.length < 8) return null;
    let size = u32(head, 0);
    let header = 8;
    if (size === 1) {
      if (head.length < 16) return null;
      size = u64(head, 8);
      header = 16;
    } else if (size === 0) {
      size = fileSize - at;
    }
    if (size < header) return null;
    if (type(head, 4) === 'moov') {
      if (size > MAX_MOOV_BYTES) return null;
      const moov = await read(at, at + size);
      const mvhd = findChild(moov, header, moov.length, 'mvhd');
      return mvhd ? mvhdCreationTime(moov, mvhd.body, mvhd.end) : null;
    }
    at += size;
  }
  return null;
}
