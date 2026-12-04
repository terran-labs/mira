/**
 * Land mushrooms for the grottos (#37): one stalk and its cap, in three styles, built with
 * the reef's own solid builder so they carry the same vertex data and the same gill light
 * (`fungalGlow` in bioGlow.ts) as the sea mushrooms these designs came from.
 *
 *   0 umbrella  the sea mushroom's own cap: a broad scalloped dome on a curving stalk.
 *   1 bell      a tall narrow cap, like an ink cap, on a slender stalk.
 *   2 table     a wide low cap, nearly flat, on a short thick stalk.
 *
 * Every surface is a loft of rings with welded normals: no facet anywhere. A shape is 3 m
 * tall as built, its foot sunk 0.7 m so it stands on a slope, and is scaled where it is planted.
 */
import {
  SolidBuilder, add, bend, dice, frameFor, lathe, lerp3, mixc, mul, pathRings, reefPaletteFor, unit,
  type LathePoint, type SolidMesh, type V3,
} from './reefShapes'
import { hash2 } from './noise'

export const GROTTO_STYLES = 3
/** Shapes of each style: a grotto mixes them so no two neighbours are the same mushroom. */
export const GROTTO_VARIANTS = 3
/** Height of a shape as built, metres, and how far its foot is sunk. */
export const GROTTO_HEIGHT = 3
export const GROTTO_SUNK = 0.7

/** What a style's stalk is, as built: for its collider. Radius at the waist, metres. */
export const GROTTO_STEM: readonly { radius: number }[] = [{ radius: 0.3 }, { radius: 0.2 }, { radius: 0.42 }]

/** The cap's rings by zone (`FungalInputs.zone`): gills at the stem, mid gill, gills at the edge, rim, shoulder, upper cap, crown. */
const CAP_ZONE = [1, 1.5, 2, 3, 4, 4.5, 5]
const TAU = Math.PI * 2

/** Cap profiles, as (radius, height) in units of the cap's radius, one a zone. */
const PROFILE: readonly (readonly [number, number])[][] = [
  [[0, 0.02], [0.62, 0.05], [0.96, 0.08], [1.02, 0.22], [0.84, 0.42], [0.52, 0.6], [0.18, 0.7]],
  [[0, 0.04], [0.66, 0.0], [0.98, 0.04], [1.03, 0.3], [0.92, 0.8], [0.62, 1.3], [0.2, 1.62]],
  [[0, 0.02], [0.6, 0.035], [0.97, 0.05], [1.02, 0.13], [0.9, 0.22], [0.56, 0.29], [0.18, 0.32]],
]
/** Cap radius and stalk radius of each style, metres, for a 3 m mushroom. */
const BUILD: readonly { cap: number; stem: number }[] = [{ cap: 1.6, stem: 0.3 }, { cap: 0.78, stem: 0.2 }, { cap: 2.25, stem: 0.42 }]

/** The mushroom of `style` and `variant` for a world's grotto `seed` and biome `look`. The same inputs always give the same shape. */
export function buildGrottoShroom(style: number, variant: number, seed: number, look: number): SolidMesh {
  const s = Math.max(0, Math.min(GROTTO_STYLES - 1, style | 0))
  const d = dice(hash2(s * 17 + (variant | 0), 131, seed >>> 0))
  const [stemC, capC, rimC, gillC] = reefPaletteFor(look).mushroom
  const b = new SolidBuilder()
  const capR = BUILD[s].cap * d.f(0.92, 1.08), stemR = BUILD[s].stem * d.f(0.92, 1.08)
  const lean = d.f(0.05, s === 1 ? 0.42 : 0.26), turn = d.f(0, TAU)
  const leanX = Math.cos(turn) * lean, leanZ = Math.sin(turn) * lean
  const capTop = PROFILE[s][6][1] * capR
  const foot: V3 = [0, -GROTTO_SUNK, 0]
  const neck: V3 = [leanX, GROTTO_HEIGHT - capTop * 0.92, leanZ]
  const mid = add(lerp3(foot, neck, 0.5), [leanZ * 0.5, 0.1, -leanX * 0.5] as V3)
  const stemRings = pathRings(bend(foot, mid, neck, 6), t => ({
    // Flared at the foot, waisted, and opening a little under the cap.
    r: stemR * (1.34 - 0.6 * Math.sin(t * Math.PI * 0.75) + 0.16 * t * t),
    c: mixc(stemC, gillC, t * 0.35),
  }))
  // Zone 0 at the foot, rising short of the gills' 1 at the neck.
  b.loft(stemRings, 20, { creases: [0, 6], bio: { along: i => 0.65 * (i / 6) ** 2, organ: 0 } })

  const capAxis = unit([leanX * 0.3, 1, leanZ * 0.3])
  const f = frameFor(capAxis, [0, 0, 1])
  // Sunk a little onto the neck so stalk and cap meet solidly.
  const origin: V3 = add(neck, mul(capAxis, -0.08 * capR))
  const tone = [gillC, mixc(gillC, capC, 0.2), mixc(gillC, rimC, 0.55), rimC, mixc(capC, rimC, 0.45), capC, mixc(capC, rimC, 0.25)]
  const profile: LathePoint[] = PROFILE[s].map(([r, y], i) => ({
    r: i === 0 ? stemR * 0.65 : r * capR, y: y * capR, c: tone[i], glow: i === 6 ? 0.2 : i >= 4 ? 0.06 : undefined,
  }))
  const capRings = lathe(profile, origin, f.u, f.v)
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU), lobes = d.i(6, 9)
  // Forty-eight round the cap: at nine metres across, fewer shows its sides against the sky.
  b.loft(capRings, 48, {
    creases: [0, 2, 3],
    // Broad scallops only: a finer ripple than the cap has segments for shows as corners on its rim.
    radial: (a, i) => (i === 0 ? 1 : 1 + 0.05 * Math.cos(lobes * a + p1) + 0.025 * Math.cos(3 * a + p2)),
    paint: (i, k) => {
      const spot = 0.5 + 0.5 * Math.sin(k * 2.5 + i * 2.1 + p1) * Math.cos(k * 1.7 - i * 1.4 + p2)
      // The gills and rim are drawn by the glow from the zone; here glow marks only the cap's freckles.
      if (i >= 4 && spot > 0.72) return { c: rimC, glow: 0.85 }
      return undefined
    },
    bio: { along: i => CAP_ZONE[i], organ: 0, plane: { o: origin, u: f.u, v: f.v } },
  })
  return b.build()
}
