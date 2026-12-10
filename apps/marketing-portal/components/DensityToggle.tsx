'use client';

import { DENSITIES, DENSITY_LABEL, type Density } from '../lib/density';

/** Large / Comfortable / Compact. Compact is hidden on a phone, where tiles stay two across. */
export default function DensityToggle({ value, onChange }: { value: Density; onChange: (d: Density) => void }) {
  return (
    <div role="group" aria-label="Photo size" className="inline-flex overflow-hidden rounded-lg border border-neutral-300 dark:border-neutral-700">
      {DENSITIES.map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={value === d}
          onClick={() => onChange(d)}
          className={`min-h-11 px-3 text-sm font-medium ${d === 'compact' ? 'hidden sm:block' : ''} ${value === d ? 'bg-brand text-white' : ''}`}
        >
          {DENSITY_LABEL[d]}
        </button>
      ))}
    </div>
  );
}
