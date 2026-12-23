/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */

import { videoPreload } from '../lib/library';
import LoadingImage from './LoadingImage';

/**
 * Shows a photo or a video from a short-lived link. Videos load only when played.
 * Grid thumbs fill their tile (cropped); a full view always shows the whole photo.
 */
const canDraw = (mime: string | null | undefined) => {
  if (!mime) return true;
  if (mime.startsWith('video/')) return true;
  return mime.startsWith('image/') && !/hei[cf]/i.test(mime) && !/tiff/i.test(mime);
};

export default function Media({
  url,
  mime,
  alt,
  className = '',
  thumb = false,
  poster,
  playbackReady,
  startAt,
}: {
  url: string | null;
  mime: string | null | undefined;
  alt: string;
  className?: string;
  thumb?: boolean;
  /** Videos: a still frame to show before play. */
  poster?: string | null;
  /** Videos: true when `url` is the playback copy. */
  playbackReady?: boolean;
  /** Videos: start playing at this many seconds (a link from the Faces page: "here is when this person is in it"). */
  startAt?: number;
}) {
  if (!url) {
    return (
      <div className={`flex items-center justify-center bg-neutral-100 text-sm text-neutral-500 dark:bg-neutral-900 ${className}`}>
        No preview
      </div>
    );
  }
  // Browsers cannot draw HEIC/HEIF (or non-image files). Show a label and a link, not a broken image.
  if (!canDraw(mime)) {
    const kind = (mime ?? 'file').split('/')[1]?.toUpperCase() ?? 'FILE';
    return (
      <div className={`flex flex-col items-center justify-center gap-1 bg-neutral-100 p-2 text-center text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400 ${className}`}>
        <span className={thumb ? 'text-xs font-semibold' : 'text-lg font-semibold'}>{kind}</span>
        {!thumb && (
          <>
            <span className="text-sm">This browser cannot show this file.</span>
            <a href={url} target="_blank" rel="noopener noreferrer" className="min-h-11 py-2 text-sm font-medium text-brand underline dark:text-sky-400">
              Open or download
            </a>
          </>
        )}
      </div>
    );
  }
  if (mime?.startsWith('video/')) {
    return thumb ? (
      <div className={`flex items-center justify-center bg-neutral-900 text-3xl text-white ${className}`} aria-label={`Video: ${alt}`}>
        ▶
      </div>
    ) : (
      <video src={startAt && startAt > 0 ? `${url}#t=${Math.floor(startAt)}` : url} controls preload={videoPreload(playbackReady)} poster={poster ?? undefined} className={className} aria-label={alt} />
    );
  }
  // Grid tiles have a fixed box (an aspect ratio), so they get a spinner and a Retry while they load.
  if (thumb) return <LoadingImage src={url} alt={alt} className={className} compact />;
  return <img src={url} alt={alt} loading="lazy" decoding="async" className={`${thumb ? 'object-cover' : 'object-contain'} ${className}`} />;
}
