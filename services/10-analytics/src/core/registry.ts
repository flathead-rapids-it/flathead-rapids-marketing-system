// The reviewed registry. The JSON files are the source; the meas_* tables are a cache (design 5.1).
import { createHash } from 'node:crypto';
import metricsJson from '../registry/metrics.json';
import dimsJson from '../registry/dims.json';
import type { DimDef, MetricDef } from './types.js';

export const METRICS = metricsJson as MetricDef[];
export const DIMS = dimsJson as DimDef[];

/** Changes when any registry file changes. The collector (M2) upserts the tables when it differs. */
export const registryHash = (): string =>
  createHash('sha256').update(JSON.stringify([METRICS, DIMS])).digest('hex').slice(0, 16);
