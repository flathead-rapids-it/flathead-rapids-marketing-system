/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useState } from 'react';
import type { Rect } from '../lib/crop';

/** Shows only the cropped part of the original photo, at the crop's shape. */
export default function CropPreview({ url, rect, alt, className = '' }: { url: string; rect: Rect; alt: string; className?: string }) {
  const [srcW, setSrcW] = useState(0);
  return (
    <div className={`relative overflow-hidden bg-neutral-100 dark:bg-neutral-900 ${className}`} style={{ aspectRatio: `${rect.w} / ${rect.h}` }}>
      <img
        src={url}
        alt={alt}
        onLoad={(e) => setSrcW(e.currentTarget.naturalWidth)}
        className="absolute max-w-none"
        style={
          srcW
            ? { width: `${(srcW / rect.w) * 100}%`, left: `${(-rect.x / rect.w) * 100}%`, top: `${(-rect.y / rect.h) * 100}%` }
            : { opacity: 0 }
        }
      />
    </div>
  );
}
