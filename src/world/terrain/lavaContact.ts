/**
 * Where lava meets the ground (#685), keyed to the lava's own level, not to the sea's.
 *
 * The owner, 17 December 2026, on Fire: the ground's dark texture did not blend into the glowing
 * lava. Measured at his pose (Fire 569795, Medium): every contact there sits 17.8 to 30.5 m above
 * the lava sea, so the terrain's shore glow, which is measured from the sea, was zero at all of
 * them, while the lava's edge carries the ember that glow is meant to match
 * (fx/material.ts LAVA_SHORE_CHILL.contactEmber). The lava side already keys its crust to its
 * depth over the bed.
 *
 * With this trial on, the ground keys its shore glow and gloss to its height over the nearest lava's
 * own level (the bank field's level: the visible body inside lava, else the nearest body), so the
 * ember lands on the real wet line, where height is 0, at a pool or river at any altitude. The bank field's
 * mapped edge (discs and strips) is used only to limit the spread, never as the wet line: a pool's disc
 * can run metres past where its lava meets the ground.
 *
 * Limits, mirrored by lavaBanks.ts bankGround and held by tests/world/lava-contact-685.test.ts:
 * - Sideways: gone CONTACT_LATERAL metres past the mapped edge, smoothly, so no circle shows.
 * - Below the level inside a body (the floor under the lava): gone within CONTACT_UNDER.
 * - Below the level beside a body (a valley under a perched river): gone within
 *   CONTACT_BELOW_REACH. The two blend over the first metre outside, so the disc edge leaves no step.
 * - The sea's own glow is unchanged; the ground takes the larger of the two, never their sum.
 *
 * Off (the default), the ground is exactly as before.
 */
import { defineParam } from '../../../shared/params'

/** The trial switch (#685). Client only; off keeps the shipped contact. */
export const lavaContactLocal = defineParam<boolean>({
  id: 'lava.contactLocal', label: 'Lava contact (trial): ground glows from the nearest lava\'s own level',
  group: 'Lava', scope: 'client', default: false,
})

/** Metres past the bank field's mapped edge over which the local contact fades out. */
export const CONTACT_LATERAL = 4
/** Metres below the lava's level that ground inside its body (under the lava) keeps any of it. */
export const CONTACT_UNDER = 0.35
/** Metres below the lava's level that ground beside its body keeps any of it. */
export const CONTACT_BELOW_REACH = 1.2
/** The lowest roughness the trial's shore gloss takes ground to (the sea's shore gloss bottoms at 0.52 - 0.12). */
export const CONTACT_GLOSS_FLOOR = 0.4

const herm01 = (t: number) => { const u = t < 0 ? 0 : t > 1 ? 1 : t; return u * u * (3 - 2 * u) }

/**
 * bankGround's `away` at a ground point: `distance` the field's metres past the mapped edge (0 inside
 * a body) combined with the height `h` over the level, so dry ground well above a pool inside its
 * disc is also away from the lava.
 */
export function contactAway(distance: number, h: number): number {
  return Math.hypot(distance, Math.max(h, 0) * 0.6)
}

/**
 * The local contact's weight at a ground point: `away` from contactAway and `h` the height over the
 * local lava's level (negative below it). 1 at the wet line.
 */
export function contactWeight(away: number, h: number): number {
  const lateral = 1 - herm01(away / CONTACT_LATERAL)
  if (h >= 0) return lateral
  const reach = CONTACT_UNDER + (CONTACT_BELOW_REACH - CONTACT_UNDER) * herm01(away)
  return lateral * (1 - herm01(-h / reach))
}

/**
 * terrain/material.ts shoreGlow's profile by height over the level, with the cracks at `cracks` (0..1).
 * At height 0 with no cracks it is the lava edge's base ember (fx/material.ts contactEmber). That is
 * the only equality across the seam: the cracks, the pulse and the bank's scorch and light come after.
 */
export function shoreProfile(h: number, cracks = 0): number {
  const s = 1 - herm01((h + 1.5) / 4.5)
  return s * s * 0.55 + (h < 1.2 ? (1 - herm01((h + 0.2) / 1.4)) * cracks * 1.4 : 0)
}

/**
 * The ground's shore glow before the pulse: the larger of the sea's (scaled by `seaGlow`, the
 * terrain's glow, 1 only with a lava sea or crater lake) and the local lava's, each by its own height.
 */
export function contactGlow(aboveSea: number, hLocal: number, weight: number, cracks = 0, seaGlow = 1): number {
  const sea = seaGlow > 0.001 && aboveSea < 3 ? shoreProfile(aboveSea, cracks) * seaGlow : 0
  return Math.max(sea, weight > 0.001 && hLocal < 3 ? shoreProfile(hLocal, cracks) * weight : 0)
}
