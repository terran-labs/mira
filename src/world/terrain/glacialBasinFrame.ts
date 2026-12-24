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
import { makeSierraBasinShape } from './glacialBasin'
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
  /** A sheer granite buttress on the far or side shore, facing the pad, inside the opening
   * view (revision 1 only, null at 0). foot: world centre of the face's foot and its ground
   * height; facing: world unit vector from the face toward the pad; width along the face,
   * depth behind it and height above the foot, metres. A home for a lakeside rock shelter. */
  readonly buttress: Buttress | null
}

export interface Buttress {
  foot: Pt & { y: number }
  facing: Pt
  width: number
  depth: number
  height: number
  /** The same in local basin coordinates, for the height function. */
  local: { foot: Pt; facing: Pt; ribAt: number; ribWidth: number; ribDepth: number; bow: number; prowAt: number; lowFrac: number; shoulder: number }
}

/** Height of the buttress above its foot level at a local point, or -Infinity outside it. A
 * face leaning at grade 3.2 behind a short talus foot, a slightly bowed plan with one broad
 * rib, steep flanks and a back slope. Its crest is one bold prow at the outer end, falling
 * unevenly towards the view centre: a shoulder, then a steeper drop to a lower flank. */
export function buttressHeight(b: Buttress, local: Pt): number {
  const l = b.local, nx = l.facing.x, nz = l.facing.z
  const dx = local.x - l.foot.x, dz = local.z - l.foot.z
  const along = -dx * nz + dz * nx
  const half = b.width / 2
  if (Math.abs(along) > half + 260 || dx * nx + dz * nz > 80) return -Infinity
  // Distance behind the face; the face bows out and carries a primary broad rib plus
  // secondary upper vertical dihedral ribs (kept off the shelter foot so the carved mouth stays clean).
  const rib = l.ribDepth * (1 - smooth(l.ribWidth * .25, l.ribWidth * .5, Math.abs(along - l.ribAt)))
  const baseT = -(dx * nx + dz * nz) + l.bow * along * along - rib
  if (baseT > b.depth + 260) return -Infinity
  // Upper dihedral vertical ribs & recessed chimneys kick in above the shelter's lower apron.
  const ribPhase = along / 26
  const ribFrac = ribPhase - Math.floor(ribPhase)
  const dihedral = 1 - 2 * Math.abs(ribFrac - .5)
  const upperRib = (dihedral * dihedral - .42) * 9.5 * smooth(12, 34, baseT)
  const t = baseT - upperRib
  const apron = 26, apronH = .42 * apron
  let face: number
  if (t < -apron) face = 0
  else if (t < 0) { const u = 1 + t / apron; face = apronH * u * Math.sqrt(u) }
  else face = apronH + 3.2 * t
  // One horizontal exfoliation bench on the upper face for angular Yosemite shelf structure.
  const benchAt = b.height * .54
  face = Math.min(face, Math.max(benchAt, apronH + 3.2 * (t - 10)))
  // Crest: a prow plateau about 56 m across (wide enough for 16 m sampling) at the outer
  // end, a steep drop off its outer side, and a stepped crenellated descent across the rest.
  const plateau = 28, low = Math.sign(-l.prowAt) || 1
  const d = (along - l.prowAt) * low
  let crest: number
  if (d < -plateau) crest = b.height - 2.4 * (-d - plateau)
  else if (d < plateau) crest = b.height
  else {
    const u = clamp((d - plateau) / Math.max(1, b.width - 2 * plateau))
    const descent = u < l.shoulder ? .3 * u / l.shoulder : .3 + .7 * (u - l.shoulder) / (1 - l.shoulder)
    // Stepped angular granite crown notches along the buttress skyline.
    const notch = Math.sin(u * Math.PI * 5.0) * .042 + Math.cos(u * Math.PI * 9.0) * .022
    crest = b.height * (1 - l.lowFrac * descent + notch * smooth(.08, .25, u) * (1 - smooth(.82, 1, u)))
  }
  crest *= 1 - .18 * clamp(t / b.depth)
  const flank = crest - 1.7 * Math.max(0, Math.abs(along) - half)
  const back = crest - .9 * Math.max(0, t - b.depth)
  return Math.min(face, flank, back)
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

const MAX_FRAME_CACHE = 32
const cache = new Map<string, SierraBasinFrame>()

/** The frame a world was made with. Deterministic in seed, settings and size; memoised. */
export function sierraBasinFrame(world: { seed: number; settings: TerrainSettings; size: number }): SierraBasinFrame {
  const seeded = seededBasin(world)
  const glacial = world.settings.alpineRelief === 4
  const key = `${world.seed | 0}:${seeded ? 1 : 0}:${glacial ? 1 : 0}:${world.size}`
  let frame = cache.get(key)
  if (!frame) {
    frame = buildFrame(world.seed | 0, seeded, glacial, world.size)
    if (cache.size >= MAX_FRAME_CACHE) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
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
    buttress: seeded ? placeButtress(r, insideAt, shape, wet, shapeCoords, toWorld, dirToWorld) : null,
  }
}

/** Seeded search for the buttress foot: 8 to 24 degrees off the view centre (the pad faces
 * the lake centre, local -z), 200 to 340 m from the pad, at least 35 m inland. */
function placeButtress(r: (i: number) => number, insideAt: (l: Pt) => number,
  shape: (x: number, z: number) => number, wet: { inside: number }, shapeCoords: (l: Pt) => Pt,
  toWorld: (l: Pt) => Pt, dirToWorld: (l: Pt) => Pt): Buttress | null {
  const side = r(300) < .5 ? -1 : 1
  const tans = [.14, .2, .25, .3, .33, .36, .4, .42, .45], dists = [300, 260, 330, 230, 340, 200, 280, 310]
  const candidates: { tan: number; dist: number; key: number }[] = []
  tans.forEach((tan, i) => dists.forEach((dist, j) => candidates.push({ tan, dist, key: r(310 + i * 7 + j) })))
  candidates.sort((a, b) => a.key - b.key)
  for (const c of candidates) {
    for (const sgn of [side, -side]) {
      const l = Math.sqrt(1 + c.tan * c.tan), dir = { x: sgn * c.tan / l, z: -1 / l }
      const foot = { x: PAD_LOCAL.x + dir.x * c.dist, z: PAD_LOCAL.z + dir.z * c.dist }
      if (insideAt(foot) > -35) continue
      // Dry ground in front of the face, so the foot can be reached along the shore.
      const front = (m: number) => ({ x: foot.x - dir.x * m, z: foot.z - dir.z * m })
      if (insideAt(front(20)) > -8 || insideAt(front(40)) > -2) continue
      // The ground under the foot, from the lake shape alone: 4 to 25 m above the water.
      const sc = shapeCoords(foot), y = shape(sc.x, sc.z)
      if (y < 4 || y > 25) continue
      const facing = { x: -dir.x, z: -dir.z }
      const width = 110 + 60 * r(330), depth = 120 + 80 * r(331), height = 150 + 90 * r(332)
      // The prow stands at the end away from the view centre (larger |local x|), so the
      // buttress frames one side and falls away towards the middle of the view.
      const alongX = -facing.z, outer = Math.sign(alongX * dir.x) || 1
      const local = {
        foot, facing, ribAt: (r(337) - .5) * width * .4, ribWidth: 50 + 40 * r(338), ribDepth: 12 + 14 * r(339),
        bow: 1 / (900 + 1400 * r(340)), prowAt: outer * (width / 2 - 36), lowFrac: .4 + .15 * r(333), shoulder: .3 + .25 * r(334),
      }
      return { foot: { ...toWorld(foot), y }, facing: dirToWorld(facing), width, depth, height, local }
    }
  }
  return null
}
