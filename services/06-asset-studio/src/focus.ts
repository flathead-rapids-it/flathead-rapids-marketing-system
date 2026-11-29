// Finds what a crop should keep in view, using Rekognition. The client is passed in,
// so tests need no AWS.
import { DetectFacesCommand, DetectLabelsCommand, type RekognitionClient } from '@aws-sdk/client-rekognition';
import { union, type Box } from './crop.js';

/** Label names whose boxes count as "the action". Lower case. */
const ACTION_LABELS = new Set(['person', 'human', 'soccer ball', 'ball', 'football', 'sport', 'team sport']);

interface Ratios {
  Left?: number;
  Top?: number;
  Width?: number;
  Height?: number;
}

/** Rekognition boxes are fractions of the image. Turns one into pixels, kept inside the image. */
export function toPixels(b: Ratios | undefined, imgW: number, imgH: number): Box | null {
  if (!b || b.Width === undefined || b.Height === undefined) return null;
  const x = Math.max(0, (b.Left ?? 0) * imgW);
  const y = Math.max(0, (b.Top ?? 0) * imgH);
  const w = Math.min(imgW - x, b.Width * imgW);
  const h = Math.min(imgH - y, b.Height * imgH);
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

export type Focus = { box: Box; found: 'faces' | 'labels' } | null;

/**
 * The box around every face, else around people and balls, else null.
 * `jpeg` is the upright image (or a smaller copy of it): boxes are fractions, so a copy works.
 * A Rekognition failure counts as "nothing found": a crop is still better than an error.
 */
export async function detectFocus(rek: RekognitionClient, jpeg: Buffer, imgW: number, imgH: number): Promise<Focus> {
  try {
    const faces = await rek.send(new DetectFacesCommand({ Image: { Bytes: jpeg } }));
    const boxes = (faces.FaceDetails ?? []).map((f) => toPixels(f.BoundingBox, imgW, imgH)).filter((b): b is Box => !!b);
    const all = union(boxes);
    if (all) return { box: all, found: 'faces' };

    const labels = await rek.send(new DetectLabelsCommand({ Image: { Bytes: jpeg }, MaxLabels: 25, MinConfidence: 60 }));
    const hits = (labels.Labels ?? [])
      .filter((l) => ACTION_LABELS.has((l.Name ?? '').toLowerCase()))
      .flatMap((l) => l.Instances ?? [])
      .map((i) => toPixels(i.BoundingBox, imgW, imgH))
      .filter((b): b is Box => !!b);
    const group = union(hits);
    return group ? { box: group, found: 'labels' } : null;
  } catch (err) {
    console.error('detectFocus failed', { err: String(err) });
    return null;
  }
}
