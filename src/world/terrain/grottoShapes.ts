/**
 * Land mushrooms for the grottos (#37): one stalk and its cap, in three styles, built with
 * the reef's own solid builder so they carry the same vertex data as the sea mushrooms these
 * designs came from (a zone along the organ and the cap's own plane, which the gill light reads).
 *
 *   0 umbrella  a broad dome on a curving stalk.
 *   1 bell      a tall narrow cap, like an ink cap, on a slender stalk.
 *   2 table     a wide low cap, nearly flat, on a short thick stalk.
 *
 * Nothing here is faceted or creased. A cap is one welded skin: a concave underside, a rolled
 * lip and a dome, lathed from a smooth profile, its rim wandering in and out and up and down
 * so no cap is a disc. A stalk bends, flares into a skirt where it enters the ground and opens
 * under the cap. Each shape comes in GROTTO_LODS levels of detail, from 96 round the cap down
 * to 14, all from the same seeded numbers: the same height, lean, bend and the same broad
 * lobes on the rim, so one level swapped for the next moves the outline by a pixel or two.
 * Only the finest ripple of the rim is left out where there are too few segments to carry it.
 *
 * The three shapes of a style are three builds (#283), not three throws of the same dice: one
 * broad and low with a rim that wanders widely, one as the style is drawn, one narrow and
 * tall with a near-even rim. Which is which turns with the seed.
 *
 * A shape carries no colour of its own. Its vertex colour is a shade (the stalk darker toward
 * the ground); the paint is its species', which the grotto's material lays on by zone
 * (`grottoSpecies.ts`), so one shape serves every species.
 *
 * A shape is 3 m tall as built, its foot sunk 0.7 m so it stands on a slope, and is scaled
 * where it is planted.
 */
import {
  SolidBuilder, add, dice, dot, frameFor, lathe, lerp3, mul, pathRings, sub, unit,
  type LathePoint, type RGB, type SolidMesh, type V3,
} from './reefShapes'
import { hash2 } from './noise'
import { Vector3 } from 'three'
import { ConvexHull } from 'three/addons/math/ConvexHull.js'

export const GROTTO_STYLES = 3
/** Shapes of each style: a grotto mixes them so no two neighbours are the same mushroom. */
export const GROTTO_VARIANTS = 3
/** Height of a shape as built, metres, and how far its foot is sunk. */
export const GROTTO_HEIGHT = 3
export const GROTTO_SUNK = 0.7
/** Levels of detail, 0 the lightest. Each: round the cap, round the stalk, rings up the stalk, and rings of the underside, the lip and the dome. */
export const GROTTO_LODS = 4
const LOD: readonly { cap: number; stem: number; stemN: number; under: number; lip: number; top: number }[] = [
  { cap: 14, stem: 7, stemN: 4, under: 2, lip: 2, top: 3 },
  { cap: 28, stem: 12, stemN: 6, under: 4, lip: 3, top: 5 },
  { cap: 48, stem: 18, stemN: 8, under: 5, lip: 4, top: 7 },
  { cap: 96, stem: 28, stemN: 10, under: 7, lip: 6, top: 10 },
]

/** Each style as built, metres: the cap's radius, the stalk's radius at its waist, and the cap's height, lip radius and underside rise as shares of the cap's radius. */
export const GROTTO_BUILD: readonly { cap: number; stem: number; high: number; lip: number; under: number; fill: number }[] = [
  { cap: 1.6, stem: 0.3, high: 0.68, lip: 0.075, under: 0.2, fill: 1 },
  { cap: 0.8, stem: 0.2, high: 1.55, lip: 0.07, under: 0.55, fill: 0.72 },
  { cap: 2.25, stem: 0.42, high: 0.3, lip: 0.05, under: 0.07, fill: 0.62 },
]

/** The three builds of a style: the cap's radius, its height, the stalk's girth and how far the rim wanders, each as a share of the style's own. */
const BUILDS: readonly { cap: number; high: number; stem: number; wave: number }[] = [
  { cap: 1.12, high: 0.84, stem: 1.14, wave: 1.5 },
  { cap: 1, high: 1, stem: 1, wave: 1 },
  { cap: 0.87, high: 1.2, stem: 0.86, wave: 0.55 },
]
/** A table cap is already wide and thin: it wanders less, so its outline holds at the lightest level. */
const WAVE_BY_STYLE = [1, 1.1, 0.75] as const

const TAU = Math.PI * 2
const ease = (t: number): number => t * t * (3 - 2 * t)

/** The collider and each level of the drawn shape use the same seeded neck. */
function proportions(style: number, variant: number, seed: number) {
  const s = Math.max(0, Math.min(GROTTO_STYLES - 1, style | 0))
  const d = dice(hash2(s * 17 + (variant | 0), 131, seed >>> 0)), B = GROTTO_BUILD[s]
  const V = BUILDS[(((variant | 0) + (seed >>> 0)) % BUILDS.length + BUILDS.length) % BUILDS.length]
  const capR = B.cap * V.cap * d.f(0.95, 1.05), stemR = B.stem * V.stem * d.f(0.94, 1.06)
  const capHigh = B.high * V.high * capR
  return { s, B, V, d, capR, stemR, capHigh, neckHeight: GROTTO_HEIGHT - capHigh * 0.9 }
}

export function grottoNeckHeight(style: number, variant: number, seed: number): number {
  return proportions(style, variant, seed).neckHeight
}

export interface GrottoContactProfile {
  foot: V3
  mid: V3
  neck: V3
  /** The whole cap as one convex hull, from the coarsest level (kept for the legacy shape). */
  capHull: Float32Array
  /**
   * The cap as GROTTO_CAP_WEDGES convex pieces round its axis, each the hull of the finest drawn
   * level's skin in its sector (issue 625). One hull of the whole cap bridges the dips of a
   * wandering rim and cuts the dome's curve with the coarse level's few rings; sectors follow both.
   * Each holds only its hull's own vertices, so a collider built from it computes little.
   */
  capWedges: Float32Array[]
  /**
   * Each wedge's hull as triangles over its `capWedges` vertices, worked out with the world under
   * the loading cover, so a cap waking in play hands Rapier a finished convex mesh instead of 16
   * hulls to compute (issue 625: about a third of the time).
   */
  capWedgeIndices: Uint32Array[]
  stemRadius: number
  capRadius: number
}

/** Sectors of a cap's collider round its axis: enough that no sector bridges a lobe of the rim. */
export const GROTTO_CAP_WEDGES = 16

/** The finest draw mesh and its contact samples come from one run of the generator. */
export function buildGrottoContactShape(style: number, variant: number, seed: number, ice = false) {
  let profile!: GrottoContactProfile
  const shape = generateShroom(style, variant, seed, GROTTO_LODS - 1, ice, samples => { profile = samples })
  return { shape, profile }
}

/** A convex hull's own vertices, a few dozen of the hundreds it was made from, and its faces as triangles over them. */
function hullMesh(points: readonly V3[]): { vertices: Float32Array, indices: Uint32Array } {
  const hull = new ConvexHull().setFromPoints(points.map(p => new Vector3(p[0], p[1], p[2])))
  const index = new Map<Vector3, number>(), vertices: number[] = [], indices: number[] = []
  const id = (p: Vector3) => {
    let k = index.get(p)
    if (k === undefined) { k = vertices.length / 3; index.set(p, k); vertices.push(p.x, p.y, p.z) }
    return k
  }
  for (const face of hull.faces) {
    const ring: number[] = []
    let edge = face.edge
    do { ring.push(id(edge.head().point)); edge = edge.next } while (edge !== face.edge)
    // A face is a convex polygon: a fan from its first corner covers it.
    for (let k = 1; k + 1 < ring.length; k++) indices.push(ring[0], ring[k], ring[k + 1])
  }
  return { vertices: Float32Array.from(vertices), indices: Uint32Array.from(indices) }
}

/**
 * The mushroom of `style` and `variant` for a world's grotto `seed`.
 * `detail` is the level of detail, 0 the lightest to GROTTO_LODS - 1. The same inputs always give the same shape.
 */
export function buildGrottoShroom(style: number, variant: number, seed: number, detail = GROTTO_LODS - 1, ice = false): SolidMesh {
  return generateShroom(style, variant, seed, detail, ice)
}

function generateShroom(style: number, variant: number, seed: number, detail: number, ice: boolean,
  saveProfile?: (profile: GrottoContactProfile) => void): SolidMesh {
  const L = LOD[Math.max(0, Math.min(GROTTO_LODS - 1, detail | 0))]
  const { s, B, V, d, capR, stemR, capHigh, neckHeight } = proportions(style, variant, seed)
  const wave = V.wave * WAVE_BY_STYLE[s]
  const b = new SolidBuilder()
  const lean = d.f(0.1, s === 1 ? 0.5 : s === 2 ? 0.24 : 0.34), turn = d.f(0, TAU), sway = d.f(0.1, 0.22) * (d.f(0, 1) < 0.5 ? -1 : 1)
  const cosTurn = Math.cos(turn), sinTurn = Math.sin(turn)
  const leanX = cosTurn * lean, leanZ = sinTurn * lean
  const foot: V3 = [0, -GROTTO_SUNK, 0]
  const neck: V3 = [leanX, neckHeight, leanZ]

  // The stalk: an S from foot to neck, never a lathe-straight column.
  const side: V3 = [-sinTurn, 0, cosTurn], along: V3 = [cosTurn, 0, sinTurn]
  const stemN = L.stemN
  const path: V3[] = []
  const centreAt = (t: number): V3 =>
    add(add(lerp3(foot, neck, t), mul(side, Math.sin(Math.PI * t) * sway)), mul(along, Math.sin(TAU * t) * -0.06))
  for (let i = 0; i <= stemN; i++) path.push(centreAt(i / stemN))
  const shade = (v: number): RGB => [v, v, v]
  const stemRings = pathRings(path, t => ({
    // A skirt where it enters the ground, a waist, and an opening under the cap.
    r: stemR * (1 + 1.5 * Math.exp(-t * 8) - 0.2 * Math.sin(Math.PI * t) + 0.24 * t * t * t),
    // Darker toward the ground, where the cap's shade and the damp are.
    c: shade(ice ? 1 : 0.5 + 0.5 * ease(Math.min(1, t * 2.2))),
  }), 1, ice ? [1, 0, 0] : undefined)
  const flutes = d.i(5, 7), fp = d.f(0, TAU)
  // Turn the buried skirt out into a low snow drift, level at the foot
  // even where the stalk leans. Keep the lower edge well below the slope.
  const span = neckHeight + GROTTO_SUNK
  if (ice) {
    const drift = (y: number, width: number) => ({
      o: centreAt((y + GROTTO_SUNK) / span), u: [1, 0, 0] as V3, v: [0, 0, -1] as V3,
      r: width * stemR, c: shade(1),
    })
    const buried = stemRings.findIndex(ring => ring.o[1] > stemR * 0.72)
    stemRings.splice(0, buried, drift(-GROTTO_SUNK, 2.15), drift(-0.06 * stemR, 2.02),
      drift(0.035 * stemR, 1.65), drift(0.12 * stemR, 1.28), drift(0.35 * stemR, 1.13))
  }
  // Flutes that run into the gills make a polygon even with many sides.
  // Fade them out at both ends. The spring still reads each ring's rest height.
  const sides = ice && detail >= 2 ? L.stem + 12 : L.stem
  const depth = L.stem >= flutes * 2 ? 0.035 : 0
  b.loft(stemRings, sides, {
    radial: (a, i) => {
      const flute = depth * Math.cos(flutes * a + fp)
      if (!ice) return 1 + flute
      const y = Math.max(0, stemRings[i].o[1] / neckHeight)
      if (i < 4) {
        // Let the drift collect on one side and vanish on the other.
        const snow = 0.42 + 0.52 * Math.cos(a + fp) + 0.26 * Math.sin(3 * a) + 0.14 * Math.cos(5 * a + fp)
        const inner = 1.13 * stemR / stemRings[i].r
        return inner + (1 - inner) * Math.max(0.02, snow)
      }
      return 1 + flute * Math.sin(Math.PI * y) ** 2
    },
    bio: {
      along: i => 0.65 * (ice ? (stemRings[i].o[1] + GROTTO_SUNK) / span : i / stemN) ** 2,
      organ: neckHeight, style: ice ? stemR : 0,
    },
  })

  // The cap, as (radius, height, zone) from the neck out along the underside, round the rolled
  // lip and up over the dome to the crown. Zones are `FungalInputs.zone`: 1 gills at the stem,
  // 2 gills at the edge, 3 the rim, 4 the shoulder, 5 the crown.
  const lip = B.lip * capR, edge = capR - lip
  const rings: { r: number; y: number; zone: number }[] = []
  const nUnder = L.under, nLip = L.lip, nTop = L.top
  for (let i = 0; i <= nUnder; i++) {
    const t = i / nUnder, r = stemR * 0.7 + (edge - stemR * 0.7) * t
    // Concave: highest at the stalk, coming down to the lip.
    rings.push({ r, y: lip + B.under * capR * (1 - t) ** 1.5, zone: 1 + t })
  }
  for (let i = 1; i <= nLip; i++) {
    const phi = -Math.PI / 2 + Math.PI * (i / (nLip + 1))
    rings.push({ r: edge + lip * Math.cos(phi), y: lip + lip * Math.sin(phi), zone: 2 + 1.3 * (i / (nLip + 1)) })
  }
  for (let i = 0; i <= nTop; i++) {
    const t = i / nTop, th = t * Math.PI * 0.485
    rings.push({ r: edge * Math.cos(th) ** B.fill, y: 2 * lip + (capHigh - 2 * lip) * Math.sin(th) ** (s === 2 ? 1.3 : 1), zone: 3.3 + 1.7 * t })
  }
  const capAxis = unit([leanX * 0.35, 1, leanZ * 0.35])
  const f = frameFor(capAxis, [0, 0, 1])
  // Sunk a little onto the neck so stalk and cap meet solidly.
  const origin: V3 = add(neck, mul(capAxis, -0.06 * capR - B.under * capR * 0.5))
  const profile: LathePoint[] = rings.map(g => ({ r: g.r, y: g.y, c: shade(1), glow: g.zone > 3.6 ? 0.06 : undefined }))
  const capRings = lathe(profile, origin, f.u, f.v)
  // The rim wanders: two or three broad lobes and a finer one, in and out and up and down,
  // fading to nothing toward the stalk and the crown so both stay round.
  // (The dome's speckle and streaks are drawn by the material: painted a vertex at a time they come out as blocks.)
  const l1 = d.i(2, 3), l2 = d.i(4, 5), p1 = d.f(0, TAU), p2 = d.f(0, TAU), p3 = d.f(0, TAU), p4 = d.f(0, TAU)
  const invCapR = 1 / capR
  const wanderTable = new Float64Array(rings.length)
  for (let i = 0; i < rings.length; i++) {
    const k = rings[i].r * invCapR
    const zOver = rings[i].zone - 3.6
    wanderTable[i] = k * k * (1 - 0.6 * (zOver > 0 ? zOver / 1.4 : 0)) * wave
  }
  const seg = L.cap, fineAmp = seg >= 28 ? 0.012 : 0
  const ox = origin[0], oy = origin[1], oz = origin[2]
  const fu = f.u, fv = f.v, ax = capAxis[0], ay = capAxis[1], az = capAxis[2]
  b.loft(capRings, seg, {
    radial: (a, i) => 1 + wanderTable[i] * (0.05 * Math.cos(l1 * a + p1) + 0.03 * Math.cos(l2 * a + p2) + (fineAmp ? fineAmp * Math.cos(7 * a + p3) : 0)),
    warp: (q, i) => {
      const rx = q[0] - ox, ry = q[1] - oy, rz = q[2] - oz
      const a = Math.atan2(rx * fv[0] + ry * fv[1] + rz * fv[2], rx * fu[0] + ry * fu[1] + rz * fu[2])
      const shift = wanderTable[i] * capR * (0.045 * Math.cos(l1 * a + p4) + 0.02 * Math.cos(l2 * a + p1))
      return [q[0] + ax * shift, q[1] + ay * shift, q[2] + az * shift]
    },
    bio: { along: i => rings[i].zone, organ: neckHeight, plane: { o: origin, u: f.u, v: f.v } },
  })
  if (saveProfile) {
    const capPoints: number[] = []
    // The coarse whole-cap hull as before, from 14 points a ring.
    const coarse = LOD[0].cap
    for (let ring = 0; ring < rings.length; ring++) {
      for (const point of b.skinPoints(ring, coarse)) capPoints.push(...point)
    }
    // Sectors: skin column k lies at angle 2πk/seg round the cap axis (the loft's own frame).
    // Each sector takes its columns and one more each side, so neighbours overlap and leave no
    // seam, and the centres of the innermost underside ring and the crown, so all meet at the axis.
    const skin: V3[][] = []
    for (let ring = 0; ring < rings.length; ring++) skin.push(b.skinPoints(ring, seg))
    const centre = (row: V3[]): V3 => mul(row.reduce((acc, q) => add(acc, q), [0, 0, 0] as V3), 1 / row.length)
    const axisPoints = [centre(skin[0]), centre(skin[skin.length - 1])]
    const capWedges: Float32Array[] = [], capWedgeIndices: Uint32Array[] = []
    for (let w = 0; w < GROTTO_CAP_WEDGES; w++) {
      const from = Math.floor(w * seg / GROTTO_CAP_WEDGES), to = Math.ceil((w + 1) * seg / GROTTO_CAP_WEDGES)
      const pts: V3[] = [...axisPoints]
      for (let k = from - 1; k <= to; k++) for (const row of skin) pts.push(row[(k % seg + seg) % seg])
      const mesh = hullMesh(pts)
      capWedges.push(mesh.vertices); capWedgeIndices.push(mesh.indices)
    }
    saveProfile({ foot: centreAt(GROTTO_SUNK / span), mid: centreAt((GROTTO_SUNK + neckHeight * .5) / span),
      neck, capHull: Float32Array.from(capPoints), capWedges, capWedgeIndices, stemRadius: stemR, capRadius: capR })
  }
  const shape = b.build()
  if (ice) {
    // The cap needs its plane, but the stem can use bio.y for how far
    // the snow spreads out from the solid foot. Never mask the stalk.
    const { bio, position } = shape
    for (let i = 0; i < bio.length && bio[i] < 1; i += 4) {
      const k = i / 4 * 3, y = position[k + 1]
      const centre = centreAt((y + GROTTO_SUNK) / span)
      const radius = Math.hypot(position[k] - centre[0], position[k + 2] - centre[2])
      bio[i + 1] = y < stemR * 0.2 ? ease(Math.max(0, Math.min(1, (radius / stemR - 1.16) / 0.46))) : 0
    }
  }
  return shape
}
