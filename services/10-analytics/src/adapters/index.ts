// The adapters and their map files, by platform id (meas_platform.adapter).
import type { MapRule } from '../core/types.js';
import facebookMap from '../registry/map.facebook.json';
import instagramMap from '../registry/map.instagram.json';
import { facebook } from './facebook.js';
import { instagram } from './instagram.js';
import type { PlatformAdapter } from './types.js';

export const ADAPTERS: Record<string, PlatformAdapter> = { facebook, instagram };
export const MAPS: Record<string, MapRule[]> = {
  facebook: facebookMap as MapRule[],
  instagram: instagramMap as MapRule[],
};
