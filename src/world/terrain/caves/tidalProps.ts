export interface TotemSpec {
  readonly id: string
  readonly x: number
  readonly z: number
  readonly height: number
  readonly yaw: number
  readonly glow: number
  readonly accent: number
  readonly zone: 'exterior' | 'totemShrine' | 'waterfall' | 'crystalLounge' | 'stage'
}

export interface GeckoSignSpec {
  readonly id: string
  readonly x: number
  readonly z: number
  readonly yaw: number
  readonly height: number
  /** Deterministic sequence of indecipherable gecko-script glyph IDs (0..7). */
  readonly glyphs: readonly number[]
  readonly glow: number
  readonly zone: 'exterior' | 'totemShrine' | 'waterfall' | 'crystalLounge' | 'stage' | 'tideCove'
}

/** Twelve glowing carved coastal driftwood/basalt totems marking the beach approach
 * and anchoring each asymmetric cavern alcove (#1690 Waves 1 & 3). */
export const TIDAL_TOTEMS: readonly TotemSpec[] = [
  // Exterior coastal beach welcome beacons flanking the wide dry beach entrance.
  { id: 'ext-beach-outer', x: 11.8, z: 27.6, height: 3.55, yaw: -0.45, glow: 0x38f8ff, accent: 0xffb84d, zone: 'exterior' },
  { id: 'ext-beach-mid', x: 11.5, z: 20.4, height: 3.15, yaw: -0.62, glow: 0xffb84d, accent: 0x62ffb8, zone: 'exterior' },
  { id: 'ext-channel-guard', x: 2.85, z: 24.4, height: 2.85, yaw: 0.42, glow: 0x62ffb8, accent: 0x38f8ff, zone: 'exterior' },
  { id: 'ext-sea-cheek', x: -11.4, z: 16.2, height: 3.35, yaw: 0.55, glow: 0xff6b9d, accent: 0x38f8ff, zone: 'exterior' },
  // Totem Shrine Alcove sanctuary arc (+x flank, elevated on the sculpted shrine terrace).
  { id: 'shrine-north', x: 14.4, z: -2.4, height: 3.45, yaw: -2.05, glow: 0xffbe4a, accent: 0xff6b54, zone: 'totemShrine' },
  { id: 'shrine-heart', x: 15.6, z: 1.0, height: 3.75, yaw: -1.62, glow: 0x38f8ff, accent: 0xffbe4a, zone: 'totemShrine' },
  { id: 'shrine-south', x: 14.2, z: 4.4, height: 3.10, yaw: -1.18, glow: 0x72ff9a, accent: 0xffbe4a, zone: 'totemShrine' },
  { id: 'shrine-entry', x: 12.1, z: 6.4, height: 2.45, yaw: -0.82, glow: 0xff805a, accent: 0x38f8ff, zone: 'totemShrine' },
  // Waterfall Grotto overlook totems.
  { id: 'fall-overlook', x: -8.0, z: -11.4, height: 2.95, yaw: 0.72, glow: 0x45f5ff, accent: 0x7effc0, zone: 'waterfall' },
  { id: 'fall-cove', x: -13.4, z: -4.8, height: 2.75, yaw: 1.32, glow: 0x62ffb8, accent: 0x45f5ff, zone: 'waterfall' },
  // Crystal Lounge & DJ stage framing totems.
  { id: 'lounge-spire', x: 11.2, z: -11.8, height: 3.20, yaw: -2.35, glow: 0xb284ff, accent: 0x45f5ff, zone: 'crystalLounge' },
  { id: 'stage-flank', x: 5.1, z: -5.2, height: 2.55, yaw: -0.65, glow: 0xff6b9d, accent: 0xffbe4a, zone: 'stage' },
] as const

/** Twelve whimsical gecko-scale signposts inscribed with procedural indecipherable
 * gecko-script glyphs scattered along the beach entrance, alcoves, and trails (#1690 Wave 3). */
export const GECKO_SIGNS: readonly GeckoSignSpec[] = [
  { id: 'sign-beach-welcome', x: 10.9, z: 24.2, yaw: -0.35, height: 1.15, glyphs: [0, 1, 2, 3], glow: 0x4ef8ff, zone: 'exterior' },
  { id: 'sign-mouth-dry', x: 10.7, z: 15.8, yaw: -0.52, height: 1.05, glyphs: [2, 5, 0, 6], glow: 0xffcf5c, zone: 'exterior' },
  { id: 'sign-tide-edge', x: 3.2, z: 19.6, yaw: 0.48, height: 0.96, glyphs: [2, 3, 7], glow: 0x6effc8, zone: 'exterior' },
  { id: 'sign-shrine-gate', x: 12.6, z: 4.8, yaw: -0.95, height: 1.08, glyphs: [4, 0, 6, 1], glow: 0xffb84d, zone: 'totemShrine' },
  { id: 'sign-shrine-altar', x: 14.1, z: -0.4, yaw: -1.68, height: 1.12, glyphs: [7, 4, 3, 5, 0], glow: 0x4ef8ff, zone: 'totemShrine' },
  { id: 'sign-shrine-lore', x: 13.0, z: -3.2, yaw: -2.1, height: 0.92, glyphs: [1, 6, 4], glow: 0xff7b9c, zone: 'totemShrine' },
  { id: 'sign-waterfall-path', x: -8.6, z: -10.8, yaw: 0.88, height: 1.04, glyphs: [2, 2, 3, 0], glow: 0x56f6ff, zone: 'waterfall' },
  { id: 'sign-waterfall-pool', x: -12.6, z: -6.2, yaw: 1.28, height: 0.98, glyphs: [3, 2, 7, 1], glow: 0x7effc0, zone: 'waterfall' },
  { id: 'sign-lounge-entry', x: 9.4, z: -9.8, yaw: -2.25, height: 1.02, glyphs: [5, 1, 6, 3], glow: 0xc292ff, zone: 'crystalLounge' },
  { id: 'sign-lounge-deep', x: 11.4, z: -10.2, yaw: -2.55, height: 0.94, glyphs: [6, 7, 5], glow: 0x56f6ff, zone: 'crystalLounge' },
  { id: 'sign-stage-front', x: 4.9, z: 3.4, yaw: -0.45, height: 0.98, glyphs: [0, 5, 4, 1], glow: 0xffcf5c, zone: 'stage' },
  { id: 'sign-cove-shore', x: -10.8, z: 6.2, yaw: 1.15, height: 0.96, glyphs: [2, 7, 0], glow: 0x6effc8, zone: 'tideCove' },
] as const

export const formations: readonly { x: number; z: number; h: number; col: number; accent: number; r: number }[] = [
    // Waterfall Grotto: cool emerald-aqua mossy rock columns framing the plunge pool.
    { x: -14.8, z: -5.4, h: 6.4, col: 0x26faff, accent: 0x64ffbe, r: 0.62 },
    { x: -7.8, z: -13.2, h: 7.2, col: 0x3ee8ff, accent: 0x7ef5c4, r: 0.66 },
    // Crystal Lounge: tall dreamy violet-cyan crystal spires.
    { x: 13.8, z: -8.6, h: 6.8, col: 0xa478ff, accent: 0x45e8ff, r: 0.58 },
    { x: 7.4, z: -14.4, h: 7.4, col: 0xc28cff, accent: 0x26faff, r: 0.62 },
    // Totem Shrine: warm amber-gold mossy basalt outcrops flanking the sanctuary.
    { x: 16.4, z: -1.6, h: 5.8, col: 0xffc145, accent: 0xff7b54, r: 0.56 },
    { x: 15.8, z: 4.8, h: 5.4, col: 0xffa838, accent: 0x72f29c, r: 0.54 },
    // Tidewater Cove: sea-washed coastal rock spire with warm coral glow.
    { x: -14.2, z: 4.8, h: 5.6, col: 0xff6e7f, accent: 0x3be6d8, r: 0.60 },
  ]

export const boulders: readonly [number, number, number, number, number][] = [
    [2.55, 16.5, 0.95, 0.58, 1.15],
    [2.35, 22.8, 1.05, 0.64, 1.25],
    [11.4, 19.2, 1.15, 0.78, 1.35],
    [12.2, 9.8, 1.05, 0.72, 1.2],
    [12.8, -4.6, 1.12, 0.82, 1.25],
    [6.2, -13.2, 1.08, 0.74, 1.18],
    [-8.4, -12.6, 1.28, 0.88, 1.4],
    [-13.8, -4.2, 1.22, 0.84, 1.3],
    [-12.6, 5.4, 1.32, 0.78, 1.45],
    [-9.8, 11.2, 1.18, 0.68, 1.35],
  ]
