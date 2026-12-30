import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'

export const DRUM_STYLES = ['vertical-drum', 'powwow-drum', 'ceremonial-gong'] as const
export type DrumStyle = (typeof DRUM_STYLES)[number]

/** The back left adult faces the fire. Leave the central driving lane and the
 * walk out past the left seats open. Drum +Z points back to the player. */
export const DRUM = { x: -1.82, z: -2.02, yaw: Math.PI / 4, player: 1, head: 1.24, radius: .63, shaft: .62, felt: .115 }
export const drumFeet = [-1, 1].flatMap(side => [-1, 1].map(end => ({ x: side * .36, z: end * .35 })))

export interface DrumStyleSpec {
  readonly style: DrumStyle
  /** Playing surface height (top rawhide head or gong boss center), metres above ground. */
  readonly head: number
  /** Horizontal half-reach of the playing surface. */
  readonly headRadius: number
  /** Vertical downward strike on a top drumhead, or forward strike on a hanging gong boss. */
  readonly strikeMode: 'top' | 'front'
  /** Target point of the felt beater center at exact strike contact (drum local space). */
  readonly sweet: readonly [number, number, number]
  /** Resting grip point and unit shaft direction (drum local space). */
  readonly rest: readonly [number, number, number]
  readonly laid: readonly [number, number, number]
}

const SPECS: Record<DrumStyle, DrumStyleSpec> = {
  'vertical-drum': {
    style: 'vertical-drum',
    head: DRUM.head,
    headRadius: .56,
    strikeMode: 'top',
    sweet: [.12, DRUM.head + DRUM.felt, .12],
    rest: [.26, DRUM.head + .054, .38],
    laid: [-1, .101, -.22],
  },
  'powwow-drum': {
    style: 'powwow-drum',
    head: .94,
    headRadius: .60,
    strikeMode: 'top',
    sweet: [.12, .94 + DRUM.felt, .12],
    rest: [.28, .94 + .054, .40],
    laid: [-1, .101, -.22],
  },
  'ceremonial-gong': {
    style: 'ceremonial-gong',
    head: 1.14,
    headRadius: .50,
    strikeMode: 'front',
    sweet: [.04, 1.14, .112 + DRUM.felt],
    rest: [.58, 1.04, .18],
    laid: [-.22, .90, .37],
  },
}

let styleOverride: DrumStyle | null = null

export function setDrumStyle(style: DrumStyle | null): void {
  styleOverride = style
}

export function drumStyle(): DrumStyle {
  if (styleOverride) return styleOverride
  const search = typeof globalThis.location?.search === 'string' ? globalThis.location.search : ''
  if (search) {
    const raw = new URLSearchParams(search).get('yetiDrum')
    if (raw && (DRUM_STYLES as readonly string[]).includes(raw)) return raw as DrumStyle
  }
  return 'vertical-drum'
}

export function drumSpec(style: DrumStyle = drumStyle()): DrumStyleSpec {
  return SPECS[style]
}

export function drumSite({ hearth, approach: a }: YetiGathering, ground: (x: number, z: number) => number) {
  const x = hearth.x + DRUM.x * a.z + DRUM.z * a.x, z = hearth.z + DRUM.z * a.z - DRUM.x * a.x
  const yaw = Math.atan2(a.x, a.z) + DRUM.yaw
  return { x, y: ground(x, z), z, hx: Math.sin(yaw), hz: Math.cos(yaw) }
}
