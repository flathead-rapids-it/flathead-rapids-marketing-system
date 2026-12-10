export type Density = 'large' | 'comfortable' | 'compact';

export const DENSITIES: Density[] = ['large', 'comfortable', 'compact'];
export const DEFAULT_DENSITY: Density = 'comfortable';
export const DENSITY_KEY = 'frys.library.density';

export const DENSITY_LABEL: Record<Density, string> = { large: 'Large', comfortable: 'Comfortable', compact: 'Compact' };

/** Anything that is not one of the three known values becomes the default. */
export function parseDensity(v: unknown): Density {
  return DENSITIES.includes(v as Density) ? (v as Density) : DEFAULT_DENSITY;
}

/**
 * The grid columns for each choice. Compact has at least as many columns as Comfortable at every width,
 * and the same two columns on a phone (Compact is not offered below the sm breakpoint).
 * Comfortable is the grid the Library had before this choice existed.
 */
export const GRID_CLASS: Record<Density, string> = {
  large: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
  comfortable: 'grid-cols-2 lg:grid-cols-4 xl:grid-cols-5',
  compact: 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8',
};

export function gridClass(d: Density): string {
  return GRID_CLASS[d];
}

/** A stored choice, or the default. Never throws: storage can be blocked. */
export function readDensity(): Density {
  try {
    return parseDensity(window.localStorage.getItem(DENSITY_KEY));
  } catch {
    return DEFAULT_DENSITY;
  }
}

export function writeDensity(d: Density): void {
  try {
    window.localStorage.setItem(DENSITY_KEY, d);
  } catch {
    /* blocked storage: the choice lasts until the page closes */
  }
}

/** `?density=compact` in the link wins over the stored choice, so a shared link can carry it. null when absent or unknown. */
export function densityFromSearch(search: string): Density | null {
  const v = new URLSearchParams(search).get('density');
  return v && DENSITIES.includes(v as Density) ? (v as Density) : null;
}
