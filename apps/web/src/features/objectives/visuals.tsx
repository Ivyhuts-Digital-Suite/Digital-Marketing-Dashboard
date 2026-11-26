import { cn } from '@/lib/cn';
import type { ObjectiveDef } from '@/lib/objectives';

/** Theme-aware colour per objective, as utility classes (text colour drives the SVG via currentColor). */
export const ACCENT: Record<ObjectiveDef['accent'], { text: string; soft: string; ring: string; bar: string }> = {
  primary: { text: 'text-primary', soft: 'bg-primary-soft', ring: 'ring-primary/30', bar: 'bg-primary' },
  accent: { text: 'text-accent', soft: 'bg-accent-soft', ring: 'ring-accent/30', bar: 'bg-accent' },
  success: { text: 'text-success', soft: 'bg-success-soft', ring: 'ring-success/30', bar: 'bg-success' },
  warning: { text: 'text-warning', soft: 'bg-warning-soft', ring: 'ring-warning/30', bar: 'bg-warning' },
  meta: { text: 'text-chart-meta', soft: 'bg-chart-meta/10', ring: 'ring-chart-meta/30', bar: 'bg-chart-meta' },
  google: { text: 'text-chart-google', soft: 'bg-chart-google/10', ring: 'ring-chart-google/30', bar: 'bg-chart-google' },
};

const S = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const F = { fill: 'currentColor' } as const;

/**
 * One small illustration per objective, each a different composition of the thing the objective
 * produces (vertical frames, speech, a page, an audience, a feed network, a search). Decorative only.
 */
export function ObjectiveArt({ composition, className }: { composition: ObjectiveDef['composition']; className?: string }) {
  return (
    <svg viewBox="0 0 160 88" aria-hidden focusable="false" className={cn('h-auto w-full', className)}>
      {composition === 'frames' && (
        <g>
          <rect x="22" y="14" width="34" height="60" rx="6" {...S} opacity=".35" />
          <rect x="104" y="14" width="34" height="60" rx="6" {...S} opacity=".35" />
          <rect x="57" y="6" width="46" height="76" rx="8" {...S} />
          <path d="M73 36v16l14-8z" {...F} />
          <path d="M65 70h30" {...S} opacity=".5" />
          <circle cx="67" cy="70" r="2.5" {...F} />
        </g>
      )}
      {composition === 'voices' && (
        <g>
          <rect x="14" y="10" width="76" height="34" rx="10" {...S} />
          <path d="M30 44l-6 12 16-12" {...S} />
          <path d="M28 22h48M28 31h30" {...S} opacity=".5" />
          <rect x="70" y="42" width="76" height="34" rx="10" {...S} opacity=".55" />
          <path d="M130 76l6 8-16-8" {...S} opacity=".55" />
          <circle cx="86" cy="59" r="6" {...F} opacity=".8" />
          <path d="M100 55h32M100 64h20" {...S} opacity=".4" />
        </g>
      )}
      {composition === 'page' && (
        <g>
          <rect x="44" y="6" width="62" height="76" rx="6" {...S} />
          <rect x="52" y="14" width="30" height="7" rx="2" {...F} />
          <path d="M52 30h46M52 38h46M52 46h32" {...S} opacity=".5" />
          <path d="M52 62l10-9 8 5 14-14" {...S} />
          <circle cx="128" cy="30" r="12" {...S} opacity=".5" />
          <path d="M137 39l8 8" {...S} opacity=".5" />
        </g>
      )}
      {composition === 'audience' && (
        <g>
          <circle cx="80" cy="44" r="36" {...S} opacity=".25" />
          <circle cx="80" cy="44" r="24" {...S} opacity=".5" />
          <circle cx="80" cy="44" r="12" {...S} />
          <circle cx="80" cy="44" r="3.5" {...F} />
          <circle cx="40" cy="26" r="3" {...F} opacity=".5" />
          <circle cx="122" cy="62" r="3" {...F} opacity=".5" />
          <circle cx="118" cy="24" r="3" {...F} opacity=".5" />
          <path d="M80 44l36-18" {...S} strokeDasharray="3 4" opacity=".6" />
        </g>
      )}
      {composition === 'network' && (
        <g>
          <path d="M36 62l44-36 46 30" {...S} opacity=".45" />
          <path d="M36 62h90" {...S} opacity=".25" />
          <circle cx="80" cy="26" r="13" {...S} />
          <circle cx="80" cy="26" r="4.5" {...F} />
          <circle cx="36" cy="62" r="9" {...S} opacity=".7" />
          <circle cx="126" cy="56" r="9" {...S} opacity=".7" />
          <rect x="62" y="64" width="36" height="14" rx="4" {...S} opacity=".5" />
        </g>
      )}
      {composition === 'query' && (
        <g>
          <rect x="16" y="10" width="128" height="22" rx="11" {...S} />
          <circle cx="34" cy="21" r="5" {...S} />
          <path d="M38 25l5 5" {...S} />
          <path d="M54 21h52" {...S} opacity=".5" />
          <path d="M28 46h60M28 54h96M28 62h44" {...S} opacity=".5" />
          <rect x="100" y="42" width="34" height="14" rx="4" {...F} opacity=".85" />
          <path d="M28 74h72" {...S} opacity=".3" />
        </g>
      )}
    </svg>
  );
}
