/**
 * The Sierra basin's frame (#762): where a world's lake, pad, islets, inlet and opening view
 * stand. Every lane that places things by the lake reads this one object: the forest, the
 * water, the fauna, the shore stones and the darkroom.
 *
 * Today's fixed basin coordinates are the frame's LOCAL coordinates. Local +z runs from the
 * lake towards the pad, so the lake lies at local -z, and the inlet mouth is the local origin.
 * World = origin + rotate(heading, local): rotation and offset only, 1 m local is 1 m world.
 * At revision 0 (every saved world) the frame is the identity, so saved worlds keep their
 * ground. At revision 1 heading, origin, the lake's length and width and its islets vary by
 * seed. The lake body stretches only beyond the inlet mouth, so the inlet, the arrival shelf
 * and the pad keep their exact local layout.
 */
import { makeSierraBasinShape } from './sierraBasin'
import { alpineRevision, type TerrainSettings } from './settings'

export interface Pt { x: number; z: number }

export interface SierraBasinFrame {
  /** The revision it was built for. At 0 it is the identity. */
  readonly revision: number
  /** World position of the local origin (the inlet mouth). */
  readonly origin: Pt
  /** Unit vector: world direction of local -z (from the pad, across the lake). */
  readonly heading: Pt
  /** Local to world. */
  toWorld(local: Pt): Pt
  /** World to local, through the nearest tile copy, so it is safe across the seam. */
  toLocal(world: Pt): Pt
  /** A world direction for a local direction (no offset). */
  dirToWorld(local: Pt): Pt
  /** Arrival pad, world. dir is the pad's back direction, a unit vector from the lake toward
   * the pad (local +z); a vehicle spawns facing the lake centre instead (spawn.ts
   * sierraEntryHeading). radius is the flat shelf; keepOut is the clear radius for plants and
   * animals. */
  readonly pad: Pt & { dirX: number; dirZ: number; radius: number; keepOut: number }
  /** Lake, world: centre, the y = 0 waterline as a closed counter-clockwise polygon of 64
   * points, and the greatest distance from the centre to the waterline. */
  readonly lake: { centre: Pt; outline: readonly Pt[]; radius: number }
  /** Rocky islets standing above the water, world: centre, ellipse radii along and across
   * their axis, and the axis as a world unit vector. 0 to 3 by seed (one at revision 0). */
  readonly islets: readonly (Pt & { along: number; across: number; axis: Pt })[]
  /** Where the inlet channel meets the lake and where the far end of the lake lies, world,
   * each with its flow direction. Today's basin has no outlet stream: the outlet is the far
   * shore on the lake's axis, where one would leave. */
  readonly inlet: Pt & { flowX: number; flowZ: number }
  readonly outlet: Pt & { flowX: number; flowZ: number }
  /** A dry point on the near shore about 4 m above the water, with the lake ahead. */
  readonly nearShore: Pt & { y: number }
  /** The opening view: eye (= nearShore) and the look direction across the lake. */
  readonly view: { eye: Pt; dirX: number; dirZ: number }
  /** The lake shape's own coordinates for a local point: the lake body beyond the inlet
   * mouth stretched by the seeded length and width. Identity at revision 0. */
  shapeCoords(local: Pt): Pt
  /** Seeded lake stretch, along and across the axis (1 at revision 0). */
  readonly stretch: { along: number; across: number }
}

// Local layout shared with the basin pass and today's coordinates.
const PAD_LOCAL = { x: 0, z: 24 }
const LAKE_CENTRE_LOCAL = { x: 0, z: -185 }
const EYE_LOCAL = { x: 1.67, z: -4.16, y: 4.34 }
const VIEW_LOCAL = { x: 156.9, z: -865.9 }
const INLET_LOCAL = { x: 0, z: -40 }
const OUTLET_LOCAL = { x: 0, z: -361 }
const SKERRY_LOCAL = { x: -43, z: -304, along: 30, across: 24, axis: { x: 0.8, z: -0.6 } }
const TILE_HALF_MIN = 1024

function hash(i: number, j: number, seed: number) {
  let n = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(seed, 15731)
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Is this world made with the seeded basin? The one revision gate. */
export function seededBasin(world: { settings: Pick<TerrainSettings, 'alpineRevision'>; size: number }): boolean {
  return alpineRevision(world.settings) >= 1 && world.size >= 2 * TILE_HALF_MIN
}

const cache = new Map<string, SierraBasinFrame>()

/** The frame a world was made with. Deterministic in seed, settings and size; memoised. */
export function sierraBasinFrame(world: { seed: number; settings: TerrainSettings; size: number }): SierraBasinFrame {
  const seeded = seededBasin(world)
  const glacial = world.settings.alpineRelief === 4
  const key = `${world.seed | 0}:${seeded ? 1 : 0}:${glacial ? 1 : 0}:${world.size}`
  let frame = cache.get(key)
  if (!frame) {
    frame = buildFrame(world.seed | 0, seeded, glacial, world.size)
    cache.set(key, frame)
  }
  return frame
}

function buildFrame(seed: number, seeded: boolean, glacial: boolean, size: number): SierraBasinFrame {
  const r = (i: number) => hash(i, 7331, seed)
  // Heading: any direction, as a unit vector without trigonometry.
  let hx = 0, hz = -1
  if (seeded) {
    for (let k = 0; k < 16; k++) {
      const x = r(2 * k) * 2 - 1, z = r(2 * k + 1) * 2 - 1, l = Math.sqrt(x * x + z * z)
      if (l > .2 && l <= 1) { hx = x / l; hz = z / l; break }
    }
  }
  const origin = seeded ? { x: (r(40) - .5) * 160, z: (r(41) - .5) * 160 } : { x: 0, z: 0 }
  const stretch = seeded ? { along: .8 + .4 * r(42), across: .8 + .4 * r(43) } : { along: 1, across: 1 }
  const image = (d: number) => d - size * Math.floor((d + size / 2) / size)
  const dirToWorld = (l: Pt): Pt => ({ x: -l.x * hz - l.z * hx, z: l.x * hx - l.z * hz })
  const toWorld = (l: Pt): Pt => {
    const d = dirToWorld(l)
    return { x: image(origin.x + d.x), z: image(origin.z + d.z) }
  }
  const toLocal = (w: Pt): Pt => {
    const dx = image(w.x - origin.x), dz = image(w.z - origin.z)
    return { x: -dx * hz + dz * hx, z: -(dx * hx + dz * hz) }
  }
  const shapeCoords = (l: Pt): Pt => {
    if (!seeded) return l
    const beyond = smooth(40, 120, -l.z)
    return { x: l.x * mix(1, 1 / stretch.across, beyond), z: l.z > -40 ? l.z : -40 + (l.z + 40) / stretch.along }
  }
  // The rockless lake shape reports how far inside the shore a point lies.
  const wet = { inside: 0 }
  const shape = makeSierraBasinShape(seed, glacial, true, wet)
  const insideAt = (l: Pt) => { const s = shapeCoords(l); shape(s.x, s.z); return wet.inside }

  // Waterline: march out from the lake centre to the first dry ground, then refine.
  const centreLocal = { x: LAKE_CENTRE_LOCAL.x, z: -40 + (LAKE_CENTRE_LOCAL.z + 40) * stretch.along }
  const outline: Pt[] = []
  let radius = 0
  for (let k = 0; k < 64; k++) {
    // Directions round a square, normalised: no trigonometry.
    const q = k / 16, f = q - Math.floor(q)
    const raw = q < 1 ? [1, f * 2 - 1] : q < 2 ? [1 - f * 2, 1] : q < 3 ? [-1, 1 - f * 2] : [f * 2 - 1, -1]
    const l = Math.sqrt(raw[0] * raw[0] + raw[1] * raw[1]), dx = raw[0] / l, dz = raw[1] / l
    let lo = 0, hi = 0
    for (let d = 4; d <= 600; d += 4) {
      if (insideAt({ x: centreLocal.x + dx * d, z: centreLocal.z + dz * d }) <= 0) { hi = d; break }
      lo = d
    }
    if (!hi) hi = lo
    for (let it = 0; it < 12 && hi > lo; it++) {
      const mid = (lo + hi) / 2
      if (insideAt({ x: centreLocal.x + dx * mid, z: centreLocal.z + dz * mid }) > 0) lo = mid; else hi = mid
    }
    radius = Math.max(radius, hi)
    outline.push(toWorld({ x: centreLocal.x + dx * hi, z: centreLocal.z + dz * hi }))
  }

  // Islets: today's single skerry at revision 0; 0 to 3 in deep water when seeded.
  const isletsLocal: (Pt & { along: number; across: number; axis: Pt })[] = []
  if (!seeded) {
    if (glacial) isletsLocal.push({ ...SKERRY_LOCAL })
  } else {
    const count = Math.floor(r(50) * 4)
    for (let k = 0, tries = 0; k < count && tries < 40; tries++) {
      const along = 16 + 16 * r(60 + tries), across = along * (.6 + .3 * r(80 + tries))
      const p = { x: (r(100 + tries) - .5) * 160 * stretch.across, z: -40 - (80 + 260 * r(120 + tries)) * stretch.along }
      if (insideAt(p) < along + 18) continue
      if (isletsLocal.some(o => Math.hypot(o.x - p.x, o.z - p.z) < o.along + along + 30)) continue
      const a = { x: r(140 + tries) * 2 - 1, z: r(160 + tries) * 2 - 1 }, al = Math.sqrt(a.x * a.x + a.z * a.z) || 1
      isletsLocal.push({ ...p, along, across, axis: { x: a.x / al, z: a.z / al } })
      k++
    }
  }

  const pad = toWorld(PAD_LOCAL), padDir = dirToWorld({ x: 0, z: 1 })
  const eye = toWorld(EYE_LOCAL)
  const viewLength = Math.sqrt(VIEW_LOCAL.x * VIEW_LOCAL.x + VIEW_LOCAL.z * VIEW_LOCAL.z)
  const view = dirToWorld({ x: VIEW_LOCAL.x / viewLength, z: VIEW_LOCAL.z / viewLength })
  const inflow = dirToWorld({ x: 0, z: -1 })
  const outletLocal = { x: OUTLET_LOCAL.x, z: -40 + (OUTLET_LOCAL.z + 40) * stretch.along }
  return {
    revision: seeded ? 1 : 0, origin, heading: { x: hx, z: hz }, toWorld, toLocal, dirToWorld, shapeCoords, stretch,
    // The arrival pad historically faced +z in world space: keep that at revision 0.
    pad: { ...pad, dirX: padDir.x, dirZ: padDir.z, radius: 53, keepOut: 19.8 },
    lake: { centre: toWorld(centreLocal), outline, radius },
    islets: isletsLocal.map(i => ({ ...toWorld(i), along: i.along, across: i.across, axis: dirToWorld(i.axis) })),
    inlet: { ...toWorld(INLET_LOCAL), flowX: inflow.x, flowZ: inflow.z },
    outlet: { ...toWorld(outletLocal), flowX: inflow.x, flowZ: inflow.z },
    nearShore: { ...eye, y: EYE_LOCAL.y },
    view: { eye, dirX: view.x, dirZ: view.z },
  }
}
