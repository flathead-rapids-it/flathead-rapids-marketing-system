'use client';

import { useEffect, useState } from 'react';
import { DEFAULT_DENSITY, densityFromSearch, type Density } from '../lib/density';
import { readReelDensity, writeReelDensity } from '../lib/reel-pick-flow';

/** The tile size of the Reel photo screens, remembered on this device. Read after mount so the first render matches the static page. */
export function useReelDensity(): [Density, (d: Density) => void] {
  const [density, set] = useState<Density>(DEFAULT_DENSITY);
  useEffect(() => set(densityFromSearch(window.location.search) ?? readReelDensity()), []);
  return [density, (d) => { set(d); writeReelDensity(d); }];
}
