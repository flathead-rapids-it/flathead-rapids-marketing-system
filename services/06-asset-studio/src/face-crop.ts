// The face crop: a small square picture of one face, made from the photo, kept in our own bucket under faces/.
import sharp from 'sharp';
import type { Source } from './render.js';

export const FACE_THUMB_SIZE = 128;

export const faceThumbKey = (faceId: string) => `faces/${faceId}.jpg`;

export interface Bbox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A square pixel box around a face with room around it (heads, not just eyes and mouth), kept inside the photo.
 * `box` is Rekognition's fractions of the upright photo.
 */
export function thumbBox(box: Bbox, imgW: number, imgH: number): { left: number; top: number; size: number } {
  const cx = (box.left + box.width / 2) * imgW;
  const cy = (box.top + box.height / 2) * imgH;
  const want = Math.max(box.width * imgW, box.height * imgH) * 1.8;
  const size = Math.max(1, Math.floor(Math.min(want, imgW, imgH)));
  const left = Math.min(Math.max(0, Math.round(cx - size / 2)), imgW - size);
  const top = Math.min(Math.max(0, Math.round(cy - size / 2)), imgH - size);
  return { left, top, size };
}

export async function renderFaceThumb(src: Source, box: Bbox): Promise<Buffer> {
  const t = thumbBox(box, src.width, src.height);
  return sharp(src.data)
    .rotate()
    .extract({ left: t.left, top: t.top, width: t.size, height: t.size })
    .resize(FACE_THUMB_SIZE, FACE_THUMB_SIZE, { fit: 'cover' })
    .jpeg({ quality: 80 })
    .toBuffer();
}
