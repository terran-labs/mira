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
  gatherings: {
    accent: '#7eead8',
    emptySubtitle: 'No gatherings nearby',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false" fill="currentColor">
      <circle cx="32" cy="21" r="19" opacity=".13"/>
      <ellipse cx="32" cy="34" rx="29" ry="7" opacity=".22"/>
      <path d="M5 32q0-10 9-10t9 10zm36 0q0-10 9-10t9 10z" opacity=".66"/>
      <circle cx="14" cy="16" r="4.5" opacity=".8"/><circle cx="50" cy="16" r="4.5" opacity=".8"/>
      <circle cx="32" cy="20" r="5.5"/><path d="M21 36q0-9 11-9t11 9z"/>
      <path d="M32 2v6m-11-2 4 5m18-5-4 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  },
  creatures: {
    accent: '#6be6bc',
    emptySubtitle: 'Quiet out here right now',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <circle cx="48" cy="13" r="10" fill="currentColor" fill-opacity=".14"/>
      <path d="M0 36c12-4.5 23-5.5 34-3.5s19 1.5 30-2.5v14H0Z" fill="currentColor" fill-opacity=".22"/>
      <path d="M35 16c4.2-4.4 10.2-6.2 16.5-4.8-2.8 2-4.4 4-5.2 6.8 2.6-.7 5.5-.3 8.2 1-4.5 1.3-8.4 1-12-.7-2.2 1.8-4.8 1.5-7.5-2.3Z" fill="currentColor" fill-opacity=".86"/>
      <path d="M22.2 12.6c.4-1.5 1.5-2.7 3-3.2M23.5 11.4l.7-2.4M20.2 12.8c-.7-1.4-1.9-2.4-3.4-2.8M19.1 11.5l-.8-2.2" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>
      <path d="M12.5 36.5 15.8 27c.5-1.5 1.7-2.6 3.3-3l2.6-.7-.8-4.4c-.3-1.4.4-2.8 1.7-3.4l2.7-1.2c.8-.4 1.7.1 1.8 1 .1.7-.3 1.4-1 1.7l-1.9.9.6 3.9 4.5 1.3c2.4.7 4.4 2.3 5.5 4.5l3.6 7.3c.3.6-.1 1.3-.8 1.3h-1.4c-.5 0-.9-.3-1.1-.7l-2.6-5.2-5.4-1.1-2.5 5.9c-.2.5-.7.8-1.2.8h-1.3c-.6 0-1-.6-.8-1.2l2-5.9-3.9-.3-2.4 6.5c-.2.5-.7.9-1.3.9h-1.2c-.6 0-1-.6-.8-1.2Z" fill="currentColor" fill-opacity=".95"/>
      <circle cx="33" cy="9.5" r="1.2" fill="currentColor" fill-opacity=".75"/>
      <circle cx="55.5" cy="23.5" r="1" fill="currentColor" fill-opacity=".6"/>
    </svg>`,
  },
  friends: {
    accent: '#ffbd89',
    emptySubtitle: 'No companions nearby',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" fill="currentColor">
      <circle cx="32" cy="21" r="19" opacity=".14"/>
      <path d="M7 13l10 6q5-2 9 0l8-6-2 13-11 10L9 26Z" opacity=".9"/>
      <path d="M32 17l9 5q4-2 8 0l8-5-2 11-10 9-11-9Z" opacity=".62"/>
      <path d="M32 15C15 5 32 0 32 7c1-7 17-2 0 8Z"/>
    </svg>`,
  },
  caves: {
    accent: '#a996ff',
    emptySubtitle: 'No cavern mouths charted',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <ellipse cx="32" cy="30" rx="16" ry="13" fill="currentColor" fill-opacity=".26"/>
      <path d="M0 44V16l10-8 11-4h22l11 5 10 7v28H48c0-11-5.2-19.5-16-19.5S16 33 16 44H0Z" fill="currentColor" fill-opacity=".46"/>
      <path d="M12 44c0-12.5 6.8-22 20-22s20 9.5 20 22h-5.5c0-9.6-5-16.8-14.5-16.8S17.5 34.4 17.5 44H12Z" fill="currentColor" fill-opacity=".86"/>
      <path d="M21 20l1.8 6.4 2-5.2 2.5 7.6 2.3-6.4 2.4 5.6 2.3-5.8 2.4 7 2-5.8 2.3 4.8L43 20c-3.2-2.6-6.9-4-11-4s-7.8 1.4-11 4Z" fill="currentColor" fill-opacity=".96"/>
      <path d="M29.6 36.5 32 29.5l2.4 7L32 39.2Z" fill="currentColor" fill-opacity=".95"/>
      <circle cx="32" cy="33.5" r="5.5" fill="currentColor" fill-opacity=".28"/>
      <path d="M23 41h18" stroke="currentColor" stroke-opacity=".42" stroke-width="1.4" stroke-linecap="round"/>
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
  landmarks: {
    accent: '#ff8fb3',
    emptySubtitle: 'No landmarks charted here',
    svg: `<svg class="finder-silhouette" viewBox="0 0 64 44" aria-hidden="true" focusable="false">
      <circle cx="43" cy="12" r="8.5" fill="currentColor" fill-opacity=".16"/>
      <path d="M0 37c11-4 21-4.5 32-2.5s21 1 32-3v12.5H0Z" fill="currentColor" fill-opacity=".24"/>
      <path d="M11 38V23a12 12 0 0 1 24 0v15h-5.5V23.5a6.5 6.5 0 0 0-13 0V38Z" fill="currentColor" fill-opacity=".86"/>
      <path d="M40.5 38 43 10l2.5 28Z" fill="currentColor" fill-opacity=".96"/>
      <path d="M36 38h14l-1.6-4.5H37.6Z" fill="currentColor" fill-opacity=".68"/>
      <path d="M23 11v-4M21 9h4" stroke="currentColor" stroke-opacity=".8" stroke-width="1.35" stroke-linecap="round"/>
      <circle cx="53" cy="17" r="1.2" fill="currentColor" fill-opacity=".65"/>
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
  gathering: 'M9 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0ZM6 20a6 5 0 0 1 12 0M6 6a2.5 2.5 0 1 0 0 5M2 17q0-4 4-4M18 6a2.5 2.5 0 1 1 0 5M22 17q0-4-4-4',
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
