/**
 * Procedural inline SVG scenic silhouettes and category styling for "In this world" (#1706).
 *
 * Zero bitmaps and zero `<defs>` gradient IDs so the same markup can mount simultaneously in both
 * the right-hand rail card and the Search Mira modal without SVG ID collisions or asset requests.
 */
import type { FindGroup } from '../../world/guide/worldIndex'

export interface CategoryArtSpec {
  /** Signature accent colour for the category vignette's ambient glow and active highlight. */
  readonly accent: string
  /** Fallback subtitle shown only if a category has no entries in the current world. */
  readonly emptySubtitle: string
  /** Layered 64x44 scenic silhouette SVG markup (`fill="currentColor"` + depth opacities). */
  readonly svg: string
}

/**
 * Layered scenic silhouette vignettes (`64 x 44`). Three opacity planes (distant mist/glow,
 * midground terrain/silhouette, foreground highlights) stay crisp at any DPI and in forced-colors.
 */
export const CATEGORY_ART: Record<string, CategoryArtSpec> = {
  creatures: {
    accent: '#6be6bc',
    emptySubtitle: 'Quiet out here right now',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <circle cx="48" cy="12" r="9" fill="currentColor" fill-opacity=".14"/>
      <path d="M0 35c10-5 20-7 32-4s22 2 32-3v16H0Z" fill="currentColor" fill-opacity=".24"/>
      <path d="M37 15c3.5-3.8 8.8-5.3 14.5-4.3-2.6 1.8-4 3.6-4.7 6.2 2.4-.7 5-.4 7.7.8-4.2 1.2-7.8 1-11.2-.5-2.1 1.6-4.1 1.5-6.3-2.2Z" fill="currentColor" fill-opacity=".86"/>
      <path d="M13 36l1.8-9.5-3.3-3.2c-.8-.8-.5-2 .5-2.4l5.4-1.8 2.2-4.6c.4-.9 1.6-1.1 2.2-.3l1.2 1.4 2.1-3.3c.3-.5 1-.4 1.1.2l.4 2.4 2-1.9c.5-.4 1.2.1 1 .7l-1.4 3.8-3 1.9 3.6 3.7c2 .5 4.4.8 6.4 2.4l3.5 2.8-1.4 7.7h-2.5l.6-5.7-3.4-1.7-3.7 7.4h-2.6l2.4-7.4-5.7-1.4-2.5 8.8H13Z" fill="currentColor" fill-opacity=".95"/>
      <circle cx="34" cy="9" r="1.2" fill="currentColor" fill-opacity=".8"/>
      <circle cx="55" cy="22" r="1" fill="currentColor" fill-opacity=".65"/>
    </svg>`,
  },
  caves: {
    accent: '#a996ff',
    emptySubtitle: 'No cavern mouths charted',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <ellipse cx="32" cy="31" rx="14" ry="12" fill="currentColor" fill-opacity=".16"/>
      <path d="M0 44V17l9-7 11-5h24l11 6 9 6v27H47c0-10-4.8-18-15-18s-15 8-15 18H0Z" fill="currentColor" fill-opacity=".9"/>
      <path d="M17 44c0-10 4.8-18 15-18s15 8 15 18h-6c0-6.8-3.4-12.5-9-12.5S23 37.2 23 44h-6Z" fill="currentColor" fill-opacity=".35"/>
      <path d="M22 18l1.6 6.2 1.8-5.4 2.4 7.4 2.2-6.8 2.6 5.2 2.4-5.8 2.3 6.8 2.1-6.2 2.2 4.8L43 17H22Z" fill="currentColor" fill-opacity=".95"/>
      <path d="M30 35l2-5 2 5-2 2.2Z" fill="currentColor" fill-opacity=".85"/>
      <circle cx="32" cy="33" r="4.5" fill="currentColor" fill-opacity=".22"/>
    </svg>`,
  },
  peaks: {
    accent: '#7ecbff',
    emptySubtitle: 'No high summits nearby',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <path d="M47 9.5a5.5 5.5 0 1 1-4.8 8.2 4.6 4.6 0 0 0 4.8-8.2Z" fill="currentColor" fill-opacity=".75"/>
      <path d="M0 44 13 21l9 11 9-14 12 15 9-11 12 22Z" fill="currentColor" fill-opacity=".32"/>
      <path d="M3 44 21 12l10.5 16L43 8l18 36Z" fill="currentColor" fill-opacity=".9"/>
      <path d="M21 12l4.8 8.5-3.4-1.4-2.2 2.4-2.6-2.4-2.6 1.6L21 12Zm22-4 5.4 10.6-3.8-1.9-2.2 2.6-2.4-2.8-2.8 1.8L43 8Z" fill="currentColor" fill-opacity=".42"/>
      <path d="M8 31.5c5.5-2.2 11.5-2.2 17 0 4.5 1.8 9 1.6 13.5-.4" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width="1.6" stroke-linecap="round"/>
    </svg>`,
  },
  bases: {
    accent: '#ffca7a',
    emptySubtitle: 'No outposts on this world',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <path d="M32 6v8" stroke="currentColor" stroke-opacity=".85" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="32" cy="5.5" r="1.8" fill="currentColor" fill-opacity=".95"/>
      <path d="M26 9.5a7.5 7.5 0 0 1 12 0M22.5 7a11.8 11.8 0 0 1 19 0" fill="none" stroke="currentColor" stroke-opacity=".42" stroke-width="1.3" stroke-linecap="round"/>
      <path d="M13 33a19 17 0 0 1 38 0Z" fill="currentColor" fill-opacity=".88"/>
      <path d="M20 33a12 11 0 0 1 24 0" fill="none" stroke="currentColor" stroke-opacity=".28" stroke-width="1.2"/>
      <rect x="26.5" y="25.5" width="4.2" height="7.5" rx="2.1" fill="#0d1118" fill-opacity=".72"/>
      <rect x="33.3" y="25.5" width="4.2" height="7.5" rx="2.1" fill="#0d1118" fill-opacity=".72"/>
      <path d="M5 35.5h54l-3.5 3.5H8.5Z" fill="currentColor" fill-opacity=".95"/>
      <path d="M13 39v5M51 39v5" stroke="currentColor" stroke-opacity=".55" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  },
  water: {
    accent: '#5ce8ea',
    emptySubtitle: 'No open water charted',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <circle cx="48" cy="11" r="6" fill="currentColor" fill-opacity=".22"/>
      <path d="M0 10h16c4 0 6 2.5 6 6.5V30H0Z" fill="currentColor" fill-opacity=".72"/>
      <path d="M14 14h5.5v16H14Z" fill="currentColor" fill-opacity=".35"/>
      <path d="M15.8 14v15M18.2 16v13" stroke="currentColor" stroke-opacity=".9" stroke-width="1.3" stroke-linecap="round"/>
      <path d="M0 30c6-3.2 12 3.2 18 0s12 3.2 18 0 12 3.2 18 0c3.4-1.8 6.8-1.8 10 0v14H0Z" fill="currentColor" fill-opacity=".86"/>
      <path d="M4 36.5c6-2.5 12 2.5 18 0s12 2.5 18 0 12 2.5 20 0" fill="none" stroke="currentColor" stroke-opacity=".42" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M39 24h14M42 27.5h9" stroke="currentColor" stroke-opacity=".5" stroke-width="1.3" stroke-linecap="round"/>
    </svg>`,
  },
  exit: {
    accent: '#ffe38c',
    emptySubtitle: 'You are out in the open',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <path d="M0 44V0h64v44H47V22a15 15 0 0 0-30 0v22H0Z" fill="currentColor" fill-opacity=".78"/>
      <circle cx="32" cy="21" r="10" fill="currentColor" fill-opacity=".22"/>
      <path d="M32 13v16M25.5 19.5 32 13l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M21 35h22" stroke="currentColor" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round"/>
    </svg>`,
  },
}

/** Compact 24x24 icons for individual place rows (a bot takes its mark from playerMarks.ts). */
export const FIND_ROW_ICONS: Record<Exclude<FindGroup, 'driver'>, string> = {
  creature: 'M12 12c-2.600 0-4.700 2.400-4.700 4.500 0 1.500 1.100 2.500 2.500 2.500.9 0 1.400-.4 2.200-.4s1.300.4 2.200.4c1.400 0 2.500-1 2.500-2.500 0-2.100-2.100-4.500-4.700-4.500ZM4.500 10a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0ZM8.200 6.500a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0ZM13.200 6.500a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0ZM16.900 10a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0Z',
  cave: 'M3 19c0-9 4-14 9-14s9 5 9 14h-5c0-5-1.500-8-4-8s-4 3-4 8Z',
  peak: 'M2.500 19 9 7l3.500 6L15 9l6.500 10ZM7 11l2 1.500 2-1.500',
  base: 'M4 19v-5a8 8 0 0 1 16 0v5ZM12 6V3M4 14h16M10 19v-3h4v3',
  water: 'M3 9c3-3 6 3 9 0s6 3 9 0M3 15c3-3 6 3 9 0s6 3 9 0',
  landmark: 'M12 21c-5-6-7-8.500-7-12a7 7 0 0 1 14 0c0 3.500-2 6-7 12Zm0-9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  exit: 'M10 4H5v16h5M13 8l4 4-4 4M17 12H9',
}

/** Points up; turned toward the target. */
export const GUIDE_DART = 'M12 3 19 20 12 16 5 20Z'

export const finderGlyph = (path: string, name: string): string =>
  `<svg class="${name}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`
