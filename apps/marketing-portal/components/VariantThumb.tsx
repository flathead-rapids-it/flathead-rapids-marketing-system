/* eslint-disable @next/next/no-img-element -- signed S3 links; Next image optimizing needs a server */
'use client';

import { useEffect, useState } from 'react';
import { useApi } from './Shell';

/** A small picture of one post image, whole and undistorted (letterboxed in its box, never cropped), from its short-lived link. */
export default function VariantThumb({ variantId, className = '' }: { variantId: string; className?: string }) {
  const api = useApi();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api
      .variantViewUrl(variantId)
      .then((r) => live && setUrl(r.url))
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
    };
  }, [api, variantId]);
  if (!url) {
    return <div className={`flex items-center justify-center bg-neutral-100 text-xs text-neutral-500 dark:bg-neutral-900 ${className}`}>{url === null ? 'No preview' : '…'}</div>;
  }
  return <img src={url} alt="Post image" loading="lazy" className={`bg-neutral-100 object-contain dark:bg-neutral-900 ${className}`} />;
}
