/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */

/**
 * Shows a photo or a video from a short-lived link. Videos load only when played.
 * Grid thumbs fill their tile (cropped); a full view always shows the whole photo.
 */
export default function Media({
  url,
  mime,
  alt,
  className = '',
  thumb = false,
}: {
  url: string | null;
  mime: string | null | undefined;
  alt: string;
  className?: string;
  thumb?: boolean;
}) {
  if (!url) {
    return (
      <div className={`flex items-center justify-center bg-neutral-100 text-sm text-neutral-500 dark:bg-neutral-900 ${className}`}>
        No preview
      </div>
    );
  }
  if (mime?.startsWith('video/')) {
    return thumb ? (
      <div className={`flex items-center justify-center bg-neutral-900 text-3xl text-white ${className}`} aria-label={`Video: ${alt}`}>
        ▶
      </div>
    ) : (
      <video src={url} controls preload="none" className={className} aria-label={alt} />
    );
  }
  return <img src={url} alt={alt} loading="lazy" decoding="async" className={`${thumb ? 'object-cover' : 'object-contain'} ${className}`} />;
}
