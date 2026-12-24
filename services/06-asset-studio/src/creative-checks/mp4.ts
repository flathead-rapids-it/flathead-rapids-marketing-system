/**
 * MP4 box walker over a byte buffer (the first 1-2 MB of the file is enough when moov is first).
 * Pure: no I/O. The caller does the ranged read (S3 GET `bytes=0-2097151`) and passes the bytes.
 *
 * shortcut: reads only moov/trak/edts/elst and mdia/hdlr. Fragmented MP4 (moof) is not understood
 * (our encoder never writes it). Upgrade if a variant is ever muxed fragmented.
 */
import { moovFirst } from '../reel-args.js';

export interface Mp4Walk {
  /** Top-level box types seen, in order (ftyp, moov, mdat ...). */
  boxes: string[];
  /** Major brand from ftyp ('isom', 'qt  ' ...), or null. */
  brand: string | null;
  /** moov comes before mdat. False when mdat comes first or moov is not in the buffer. */
  moovFirst: boolean;
  /** True when the buffer holds the whole moov box. */
  moovComplete: boolean;
  /** One entry per trak found. */
  tracks: { handler: string | null; hasEdts: boolean; hasElst: boolean }[];
  /** moov/trak/edts/elst in any track. Undefined when moov was not (fully) readable and no elst was seen. */
  hasEditList: boolean | undefined;
}

interface Box {
  type: string;
  start: number; // payload start
  end: number; // box end, clamped to the buffer
  complete: boolean;
}

function boxes(buf: Buffer, from: number, to: number): Box[] {
  const out: Box[] = [];
  let pos = from;
  while (pos + 8 <= to) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    let head = 8;
    if (size === 1) {
      if (pos + 16 > to) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
      head = 16;
    } else if (size === 0) {
      size = to - pos; // runs to the end of the file
    }
    if (size < head) break;
    const end = pos + size;
    out.push({ type, start: pos + head, end: Math.min(end, to), complete: end <= to });
    pos = end;
  }
  return out;
}

export function walkMp4(buf: Buffer): Mp4Walk {
  const top = boxes(buf, 0, buf.length);
  const ftyp = top.find((b) => b.type === 'ftyp');
  const moov = top.find((b) => b.type === 'moov');
  const tracks: Mp4Walk['tracks'] = [];
  if (moov) {
    for (const trak of boxes(buf, moov.start, moov.end).filter((b) => b.type === 'trak')) {
      const kids = boxes(buf, trak.start, trak.end);
      const edts = kids.find((b) => b.type === 'edts');
      const hasElst = edts ? boxes(buf, edts.start, edts.end).some((b) => b.type === 'elst') : false;
      const mdia = kids.find((b) => b.type === 'mdia');
      const hdlr = mdia ? boxes(buf, mdia.start, mdia.end).find((b) => b.type === 'hdlr') : undefined;
      // hdlr payload: version+flags (4), pre_defined (4), handler_type (4)
      const handler = hdlr && hdlr.start + 12 <= hdlr.end ? buf.toString('latin1', hdlr.start + 8, hdlr.start + 12) : null;
      tracks.push({ handler, hasEdts: !!edts, hasElst });
    }
  }
  const moovComplete = !!moov && moov.complete;
  const seen = tracks.some((t) => t.hasElst);
  return {
    boxes: top.map((b) => b.type),
    brand: ftyp && ftyp.start + 4 <= ftyp.end ? buf.toString('latin1', ftyp.start, ftyp.start + 4) : null,
    moovFirst: moovFirst(buf),
    moovComplete,
    tracks,
    // An elst we saw is proof. No elst is proof only when the whole moov was read.
    hasEditList: seen ? true : moovComplete ? false : undefined,
  };
}
