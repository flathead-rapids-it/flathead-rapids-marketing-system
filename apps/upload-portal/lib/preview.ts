// Browsers cannot draw HEIC, and a full-size photo decoded for a 56 px box wastes phone memory.
const PREVIEWABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
const THUMB_PX = 112;

export const canPreview = (mimeType: string, size: number) => PREVIEWABLE.has(mimeType) && size <= PREVIEW_MAX_BYTES;

/** A small JPEG data URL, or undefined when the browser cannot downscale. Never throws. */
export async function makeThumbnail(file: File): Promise<string | undefined> {
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: THUMB_PX, resizeQuality: 'low' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.6);
  } catch {
    return undefined;
  }
}
